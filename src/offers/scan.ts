import { localDate } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import type { OffersConfig } from '../config.ts';
import type { GridCorrection } from '../solaredge/grid.ts';
import type { Db } from '../store/db.ts';
import { BANDS, type Band } from '../tariff/bands.ts';
import { valueAt, type Tariff } from '../tariff/tariff.ts';
import { currentCost, exclusion, offerCost, readOffer, regulatedParams, totalOf, type Exclusion, type Household, type Offer, type YearCost } from './offers.ts';
import { fetchPortal } from './portal.ts';
import { consumptionProfile } from './profile.ts';
import { eachElement } from './xml.ts';

/** An offer of the ranking, with what the mail shows. */
export interface RankedOffer {
  name: string;
  site: string;
  url: string;
  code: string;
  bands: string;
  durationMonths: number;
  channels: string[];
  payments: string[];
  /** Texts of the conditions the supplier marks as limiting. */
  limiting: string[];
  /**
   * Early-withdrawal charges (condition type 05, allowed since 2024 for fixed-price electricity
   * contracts): the condition's text, '' when it is only a title; null when the offer has none.
   */
  withdrawalCharges: string | null;
  cost: YearCost;
  /** Against the current tariff: euro a year and share of its yearly bill. */
  diff: number;
  pct: number;
}

export interface ScanResult {
  /** Day of the portal's files. */
  day: string;
  kwh: Record<Band, number>;
  powerKw: number;
  resident: boolean;
  current: YearCost;
  counts: { domestic: number; fixed: number; compared: number; excluded: Partial<Record<Exclusion, number>> };
  /**
   * The CdispD the portal uses (a quarterly estimate: bills charge the month's own value, which can
   * differ a lot), applied alike to the current tariff and to every offer.
   */
  cdispd: number;
  /** Cheapest first, one per supplier and offer name. */
  best: RankedOffer[];
}

/**
 * Ranks the fixed-price offers of the portal's file for the household against its current tariff
 * (energy price and yearly fixed charges as configured today). Pure: the files are given.
 */
export function rankOffers(
  offersXml: string,
  params: Map<string, number>,
  household: Household,
  current: { eurPerKwh: Record<Band, number>; fixedPerYear: number },
  now: UnixSeconds,
  day: string,
): ScanResult {
  const regulated = regulatedParams(params, household);
  const currentYear = currentCost(current, household, regulated);
  const [y, m] = localDate(now).split('-').map(Number) as [number, number];
  // A switch takes effect from the first day of the month after next at the latest; the first year starts there.
  const start = m >= 11 ? { year: y + 1, month: m - 10 } : { year: y, month: m + 2 };
  const counts: ScanResult['counts'] = { domestic: 0, fixed: 0, compared: 0, excluded: {} };
  const byOffer = new Map<string, { o: Offer; cost: YearCost }>();
  for (const el of eachElement(offersXml, 'offerta')) {
    const o = readOffer(el);
    if (o.customer === '01') counts.domestic++;
    if (o.customer === '01' && o.type === '01') counts.fixed++;
    let why = exclusion(o, household, now);
    const cost = why ? null : offerCost(o, household, regulated, start);
    if (!why && !cost) why = 'unpriced';
    if (why) {
      if (why !== 'not_domestic' && why !== 'not_fixed') counts.excluded[why] = (counts.excluded[why] ?? 0) + 1;
      continue;
    }
    counts.compared++;
    const key = `${o.vatNumber}|${o.name.trim().toLowerCase()}`;
    const seen = byOffer.get(key);
    if (!seen || cost!.total < seen.cost.total) byOffer.set(key, { o, cost: cost! });
  }
  const best = [...byOffer.values()]
    .sort((a, b) => a.cost.total - b.cost.total)
    .slice(0, 10)
    .map(({ o, cost }) => ({
      name: o.name.trim(),
      site: o.site.replace(/^https?:\/\//, '').replace(/\/$/, ''),
      url: o.url,
      code: o.code,
      bands: o.bands,
      durationMonths: o.durationMonths,
      channels: o.channels,
      payments: o.payments,
      limiting: o.conditions.filter((c) => c.limiting && c.type !== '05').map((c) => c.text),
      withdrawalCharges: withdrawalCharges(o),
      cost,
      diff: cost.total - currentYear.total,
      pct: (cost.total - currentYear.total) / currentYear.total,
    }));
  return {
    day,
    kwh: household.kwh,
    powerKw: household.powerKw,
    resident: household.resident,
    current: currentYear,
    counts,
    cdispd: regulated.cdispd,
    best,
  };
}

/** The text of an offer's early-withdrawal charges; '' when the file gives only their title, null when there are none. */
function withdrawalCharges(o: Offer): string | null {
  const conditions = o.conditions.filter((c) => c.type === '05');
  if (conditions.length === 0) return null;
  return conditions
    .map((c) => c.text.trim())
    .filter((t) => !/^oneri\s+di\s+recesso(\s+anticipato)?\.?$/i.test(t))
    .join(' / ');
}

export interface ScanDeps {
  db: Db;
  tariff: Tariff;
  offers: OffersConfig;
  gridCorrection?: GridCorrection;
  fetchFn?: typeof fetch;
}

const META_LAST_SCAN = 'offers_last_scan';

/** Keeps the latest scan, for the dashboard. */
export function storeScan(db: Db, result: ScanResult, at: UnixSeconds): void {
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(META_LAST_SCAN, JSON.stringify({ at, result }));
}

/** The latest scan, or null when none has run yet. */
export function lastScan(db: Db): { at: UnixSeconds; result: ScanResult } | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_LAST_SCAN) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as { at: UnixSeconds; result: ScanResult }) : null;
}

/** The weekly scan: the household's last year, today's files of the portal, the ranking. */
export async function scanOffers(deps: ScanDeps, now: UnixSeconds): Promise<ScanResult> {
  const profile = consumptionProfile(deps.db, now, deps.gridCorrection);
  if (!profile) throw new Error('less than 30 days of grid import: no consumption to compare offers on');
  const powerKw = valueAt(deps.tariff.powerKw, now);
  if (!powerKw) throw new Error('TARIFF_POWER_KW is needed to compare offers');
  const portal = await fetchPortal(localDate(now), deps.fetchFn, deps.offers.portalUrl);
  const household: Household = {
    kwh: profile.kwh,
    powerKw,
    resident: deps.offers.resident,
    zone: { region: deps.offers.region, province: deps.offers.province, municipality: deps.offers.municipality },
  };
  const eurPerKwh = Object.fromEntries(BANDS.map((b) => [b, valueAt(deps.tariff.kwh.energy, now, b) ?? 0])) as Record<Band, number>;
  const fixedPerYear = valueAt(deps.tariff.year.supplyFixed, now) ?? 0;
  return rankOffers(portal.offersXml, portal.params, household, { eurPerKwh, fixedPerYear }, now, portal.day);
}

const eur = (v: number, digits = 0) => `${v.toLocaleString('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits })} €`;
const kwhPrice = (v: number) => `${v.toLocaleString('it-IT', { minimumFractionDigits: 4, maximumFractionDigits: 4 })} €/kWh`;
const pct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v * 100).toLocaleString('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${eur(Math.abs(v))}`;
const itDay = (day: string) => day.split('-').reverse().join('/');

const CHANNELS: Record<string, string> = { '01': 'solo web', '02': 'qualsiasi canale', '03': 'punto vendita', '04': 'telefono', '05': 'agenzia', '99': 'altro' };
const PAYMENTS: Record<string, string> = { '01': 'domiciliazione bancaria', '02': 'domiciliazione postale', '03': 'carta di credito', '04': 'bollettino', '99': 'altro' };
const EXCLUSIONS: Record<Exclusion, string> = {
  not_domestic: 'non domestiche',
  not_fixed: 'a prezzo variabile',
  residence: 'solo per non residenti',
  indexed: 'fisse ma legate a un indice',
  bundle_only: 'solo insieme al gas',
  no_switch: 'non per un cambio di fornitore',
  not_valid_now: 'non valide oggi',
  zone: 'non attive nella tua zona',
  consumption: 'fuori dai limiti di consumo',
  power: 'fuori dai limiti di potenza',
  bands: 'con fasce non standard',
  regulated_ppe: 'con la componente PPE',
  dispatch: 'con un dispacciamento non standard',
  unpriced: 'con prezzi non leggibili',
};

function prices(eurPerKwh: Record<Band, number>, bands: string): string {
  if (bands === '01' || BANDS.every((b) => Math.abs(eurPerKwh[b] - eurPerKwh.F1) < 1e-9)) return kwhPrice(eurPerKwh.F1);
  if (bands === '91') return `F1 ${kwhPrice(eurPerKwh.F1)}, F23 ${kwhPrice(eurPerKwh.F2)}`;
  return BANDS.map((b) => `${b} ${kwhPrice(eurPerKwh[b])}`).join(', ');
}

/** The weekly mail: the three cheapest offers against the current tariff, in euro and per cent a year. */
export function formatOffersMail(r: ScanResult): { subject: string; text: string } {
  const top = r.best.slice(0, 3);
  const first = top[0];
  const subject = !first
    ? 'offerte luce: nessuna offerta fissa confrontabile questa settimana'
    : first.diff < 0
      ? `offerte luce: ${first.name} costa ${eur(-first.diff)} l'anno in meno (${pct(first.pct)})`
      : `offerte luce: la migliore costa ${eur(first.diff)} l'anno in più (${pct(first.pct)})`;
  const total = totalOf(r.kwh);
  const share = (b: Band) => `${b} ${Math.round((r.kwh[b] / total) * 100)}%`;
  const lines = [
    `Offerte luce a prezzo fisso del Portale Offerte (file del ${itDay(r.day)}), confrontate con la tua tariffa sui prelievi degli ultimi 12 mesi.`,
    '',
    `Tariffa attuale: ${prices(r.current.eurPerKwh, '03')} e ${eur(r.current.fixedPerYear)} l'anno: circa ${eur(r.current.total)} l'anno, bolletta intera con IVA.`,
    `Consumo: ${Math.round(total).toLocaleString('it-IT')} kWh dalla rete in un anno (${BANDS.map(share).join(', ')}), ${r.powerKw.toLocaleString('it-IT')} kW, ${r.resident ? 'residente' : 'non residente'}.`,
    '',
  ];
  if (top.length === 0) lines.push('Nessuna offerta a prezzo fisso confrontabile.');
  else lines.push(`Le ${top.length === 1 ? 'più conveniente' : `${top.length} più convenienti`}:`, '');
  top.forEach((o, i) => {
    lines.push(
      `${i + 1}. ${o.name} (${o.site})`,
      `   ${eur(o.cost.total)} l'anno: ${signed(o.diff)} (${pct(o.pct)}) rispetto alla tariffa attuale`,
      `   energia ${prices(o.cost.eurPerKwh, o.bands)}, quota fissa ${eur(o.cost.fixedPerYear)} l'anno; prezzo fisso ${o.durationMonths > 0 ? `per ${o.durationMonths} mesi` : 'per una durata che il portale non indica'}`,
      `   attivazione: ${[...new Set(o.channels.map((c) => CHANNELS[c] ?? c))].join(', ')}; pagamento: ${[...new Set(o.payments.map((p) => PAYMENTS[p] ?? p))].join(', ')}`,
    );
    if (o.cost.discountNames.length > 0) lines.push(`   sconti contati (${eur(o.cost.discounts)}): ${o.cost.discountNames.join(', ')}`);
    if (o.withdrawalCharges !== null) {
      const text = o.withdrawalCharges.length > 200 ? `${o.withdrawalCharges.slice(0, 197)}…` : o.withdrawalCharges;
      lines.push(`   ⚠ penale in caso di recesso anticipato${text ? `: ${text}` : ''} (importo massimo nella scheda sintetica del venditore)`);
    }
    if (o.limiting.length > 0) lines.push(`   condizioni limitanti: ${o.limiting.map((t) => (t.length > 160 ? `${t.slice(0, 157)}…` : t)).join(' / ')}`);
    if (o.url) lines.push(`   ${o.url}`);
    lines.push('');
  });
  const excluded = Object.entries(r.counts.excluded)
    .sort((a, b) => b[1] - a[1])
    .map(([why, n]) => `${n} ${EXCLUSIONS[why as Exclusion]}`)
    .join(', ');
  lines.push(
    `Offerte domestiche nel file: ${r.counts.domestic}, di cui ${r.counts.fixed} a prezzo fisso; confrontate ${r.counts.compared}${excluded ? ` (escluse: ${excluded})` : ''}. Le offerte a prezzo variabile non sono considerate.`,
    ...(top.some((o) => o.withdrawalCharges !== null)
      ? ['Le penali di recesso anticipato sono ammesse dal 2024 solo per le offerte a prezzo fisso e per la durata del prezzo fisso: l\'importo indicato è un massimo e non può superare la perdita del venditore (D.Lgs. 210/2021, delibera ARERA 250/2023).']
      : []),
    `Il confronto è sulla bolletta intera del primo anno: energia, commercializzazione e sconti del venditore; dispacciamento (CdispD stimato dal portale, ${r.cdispd.toLocaleString('it-IT', { maximumFractionDigits: 6 })} €/kWh), trasporto, oneri di sistema e accise in vigore, uguali per tutti; IVA. Gli sconti contano solo se non hanno condizioni o chiedono bolletta elettronica e domiciliazione. Prima di cambiare leggi le condizioni dell'offerta: alcune limitazioni sono scritte solo nel testo.`,
  );
  return { subject, text: lines.join('\n') };
}
