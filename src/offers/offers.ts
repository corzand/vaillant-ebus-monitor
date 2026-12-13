import { HOME_TIME_ZONE, localToUtc } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { BANDS, type Band } from '../tariff/bands.ts';
import { child, childrenNamed, textAt, type XmlElement } from './xml.ts';

/**
 * Free-market electricity offers of the Portale Offerte (Acquirente Unico, "Trasmissione Offerte
 * Mercato Retail" v5.0) and their yearly cost for a household: fixed-price offers only. Prices in
 * the file include network losses and are applied to the kWh read by the meter.
 */

/** A first-year period of a price or discount: months from activation, until a month, or calendar months. */
export type Period = { months: number } | { until: { year: number; month: number } } | { calendarMonths: number[] };

export interface PriceInterval {
  /** FASCIA_COMPONENTE: 01 single rate or F1, 02 F2, 03 F3, 91 F2+F3, 92 F1+F3, 93 F1+F2; unset = every band. */
  band?: string;
  /** Yearly consumption range (kWh) of a progressive tier. */
  fromKwh?: number;
  toKwh?: number;
  price: number;
  /** 01 €/year, 02 €/kW (a year), 03 €/kWh, 05 € once. */
  unit: string;
  period?: Period;
}

export interface Component {
  name: string;
  macroarea: string;
  /** TIPOLOGIA 02: for green energy (macroarea 06) an option not counted; elsewhere counted anyway. */
  optional: boolean;
  intervals: PriceInterval[];
}

export interface Discount {
  name: string;
  /** CODICE_COMPONENTE_FASCIA: bands 11 F1, 12 F2, 13 F3, 91–93 groups; 01–10 regulated components. */
  targets: string[];
  /** 01 at activation, 02 within 12 months, 03 beyond 12 months. */
  validity?: string;
  /** VAT applies to the discounted amount (IVA_SCONTO 01). */
  vat: boolean;
  /** 00 none, 01 electronic bill, 02 online account, 03 electronic bill and direct debit, 99 other. */
  condition: string;
  conditionText?: string;
  period?: Period;
  prices: { kind: string; fromKwh?: number; toKwh?: number; unit: string; price: number }[];
}

export interface Offer {
  vatNumber: string;
  code: string;
  name: string;
  description: string;
  site: string;
  url: string;
  phone: string;
  /** TIPO_CLIENTE: 01 domestic. */
  customer: string;
  /** DOMESTICO_RESIDENTE: 01 residents, 02 non-residents, 03 or unset both. */
  residence?: string;
  single: boolean;
  /** TIPO_OFFERTA: 01 fixed, 02 variable, 03 flat, 04 mixed. */
  type: string;
  /** TIPOLOGIA_ATT_CONTR: 01 change of supplier, 99 always, … */
  contractCases: string[];
  /** Months of the economic conditions; -1 indefinite. */
  durationMonths: number;
  /** MODALITA: 01 web only, 02 any channel, 03 shop, 04 phone, 05 agency, 99 other. */
  channels: string[];
  /** MODALITA_PAGAMENTO: 01 bank direct debit, 02 postal, 03 card, 04 payment slip, 99 other. */
  payments: string[];
  indexed: boolean;
  validFrom: UnixSeconds;
  validTo: UnixSeconds;
  consumption: { min?: number; max?: number };
  power: { min?: number; max?: number };
  /** TIPOLOGIA_FASCE: 01 single rate, 03 F1/F2/F3, 91 F1/F23, 07 peak/off-peak, … */
  bands: string;
  dispatch: { code: string; value?: number }[];
  /** ComponentiRegolate: 01 PCV, 02 PPE. */
  regulated: string[];
  components: Component[];
  discounts: Discount[];
  conditions: { type: string; limiting: boolean; label?: string; text: string }[];
  /** ISTAT codes; null = the whole country. */
  zones: { regions: string[]; provinces: string[]; municipalities: string[] } | null;
}

const num = (s: string | undefined): number | undefined => (s === undefined || s.trim() === '' ? undefined : Number(s));

/** `GG/MM/AAAA_HH:MM:SS`, local time. */
function portalTime(s: string | undefined): UnixSeconds {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})_(\d{2}):(\d{2}):(\d{2})$/.exec(s ?? '');
  if (!m) return NaN;
  return localToUtc(Number(m[3]), Number(m[2]), Number(m[1]), Number(m[4]), HOME_TIME_ZONE) + Number(m[5]) * 60 + Number(m[6]);
}

function readPeriod(el: XmlElement | undefined): Period | undefined {
  if (!el) return undefined;
  const months = num(textAt(el, 'DURATA'));
  if (months !== undefined) return { months };
  const until = /^(\d{2})\/(\d{4})$/.exec(textAt(el, 'VALIDO_FINO') ?? '');
  if (until) return { until: { year: Number(until[2]), month: Number(until[1]) } };
  const calendarMonths = childrenNamed(el, 'MESE_VALIDITA').map((m) => Number(m.text));
  return calendarMonths.length > 0 ? { calendarMonths } : undefined;
}

/** One `<offerta>` of the file, with the fields the comparison needs. */
export function readOffer(o: XmlElement): Offer {
  const d = child(o, 'DettaglioOfferta');
  const zone = child(o, 'ZoneOfferta');
  const zones = zone
    ? {
        regions: childrenNamed(zone, 'REGIONE').map((z) => z.text),
        provinces: childrenNamed(zone, 'PROVINCIA').map((z) => z.text),
        municipalities: childrenNamed(zone, 'COMUNE').map((z) => z.text),
      }
    : null;
  const features = child(o, 'CaratteristicheOfferta');
  return {
    vatNumber: textAt(o, 'IdentificativiOfferta/PIVA_UTENTE') ?? '',
    code: textAt(o, 'IdentificativiOfferta/COD_OFFERTA') ?? '',
    name: textAt(d, 'NOME_OFFERTA') ?? '',
    description: textAt(d, 'DESCRIZIONE') ?? '',
    site: textAt(d, 'Contatti/URL_SITO_VENDITORE') ?? '',
    url: textAt(d, 'Contatti/URL_OFFERTA') ?? '',
    phone: textAt(d, 'Contatti/TELEFONO') ?? '',
    customer: textAt(d, 'TIPO_CLIENTE') ?? '',
    ...(textAt(d, 'DOMESTICO_RESIDENTE') ? { residence: textAt(d, 'DOMESTICO_RESIDENTE')! } : {}),
    single: textAt(d, 'OFFERTA_SINGOLA') !== 'NO',
    type: textAt(d, 'TIPO_OFFERTA') ?? '',
    contractCases: childrenNamed(d, 'TIPOLOGIA_ATT_CONTR').map((c) => c.text),
    durationMonths: num(textAt(d, 'DURATA')) ?? -1,
    channels: childrenNamed(d, 'ModalitaAttivazione').map((m) => textAt(m, 'MODALITA') ?? ''),
    payments: childrenNamed(o, 'MetodoPagamento').map((m) => textAt(m, 'MODALITA_PAGAMENTO') ?? ''),
    indexed: childrenNamed(o, 'RiferimentiPrezzoEnergia').length > 0,
    validFrom: portalTime(textAt(o, 'ValiditaOfferta/DATA_INIZIO')),
    validTo: portalTime(textAt(o, 'ValiditaOfferta/DATA_FINE')),
    consumption: { ...optionalNum('min', textAt(features, 'CONSUMO_MIN')), ...optionalNum('max', textAt(features, 'CONSUMO_MAX')) },
    power: { ...optionalNum('min', textAt(features, 'POTENZA_MIN')), ...optionalNum('max', textAt(features, 'POTENZA_MAX')) },
    bands: textAt(o, 'TipoPrezzo/TIPOLOGIA_FASCE') ?? '',
    dispatch: childrenNamed(o, 'Dispacciamento').map((x) => ({ code: textAt(x, 'TIPO_DISPACCIAMENTO') ?? '', ...optionalNum('value', textAt(x, 'VALORE_DISP')) })),
    regulated: childrenNamed(o, 'ComponentiRegolate').flatMap((r) => childrenNamed(r, 'CODICE').map((c) => c.text)),
    components: childrenNamed(o, 'ComponenteImpresa').map((c) => ({
      name: textAt(c, 'NOME') ?? '',
      macroarea: textAt(c, 'MACROAREA') ?? '',
      optional: textAt(c, 'TIPOLOGIA') === '02',
      intervals: childrenNamed(c, 'IntervalloPrezzi').map((i) => {
        const period = readPeriod(child(i, 'PeriodoValidita'));
        return {
          ...(textAt(i, 'FASCIA_COMPONENTE') ? { band: textAt(i, 'FASCIA_COMPONENTE')! } : {}),
          ...optionalNum('fromKwh', textAt(i, 'CONSUMO_DA')),
          ...optionalNum('toKwh', textAt(i, 'CONSUMO_A')),
          price: Number(textAt(i, 'PREZZO')),
          unit: textAt(i, 'UNITA_MISURA') ?? '',
          ...(period ? { period } : {}),
        };
      }),
    })),
    discounts: childrenNamed(o, 'Sconto').map((s) => {
      const period = readPeriod(child(s, 'PeriodoValidita'));
      const conditionText = textAt(s, 'Condizione/DESCRIZIONE_CONDIZIONE');
      return {
        name: textAt(s, 'NOME') ?? '',
        targets: childrenNamed(s, 'CODICE_COMPONENTE_FASCIA').map((c) => c.text),
        ...(textAt(s, 'VALIDITA') ? { validity: textAt(s, 'VALIDITA')! } : {}),
        vat: textAt(s, 'IVA_SCONTO') !== '02',
        condition: textAt(s, 'Condizione/CONDIZIONE_APPLICAZIONE') ?? '99',
        ...(conditionText ? { conditionText } : {}),
        ...(period ? { period } : {}),
        prices: childrenNamed(s, 'PrezziSconto').map((p) => ({
          kind: textAt(p, 'TIPOLOGIA') ?? '',
          ...optionalNum('fromKwh', textAt(p, 'VALIDO_DA')),
          ...optionalNum('toKwh', textAt(p, 'VALIDO_FINO')),
          unit: textAt(p, 'UNITA_MISURA') ?? '',
          price: Number(textAt(p, 'PREZZO')),
        })),
      };
    }),
    conditions: childrenNamed(o, 'CondizioniContrattuali').map((c) => ({
      type: textAt(c, 'TIPOLOGIA_CONDIZIONE') ?? '',
      limiting: textAt(c, 'LIMITANTE') === '01',
      ...(textAt(c, 'ALTRO') ? { label: textAt(c, 'ALTRO')! } : {}),
      text: textAt(c, 'DESCRIZIONE') ?? '',
    })),
    zones: zones && zones.regions.length + zones.provinces.length + zones.municipalities.length > 0 ? zones : null,
  };
}

function optionalNum<K extends string>(key: K, raw: string | undefined): { [P in K]?: number } {
  const n = num(raw);
  return (n === undefined || !Number.isFinite(n) ? {} : { [key]: n }) as { [P in K]?: number };
}

/** The household the offers are priced for. */
export interface Household {
  /** Yearly kWh taken from the grid in each band. */
  kwh: Record<Band, number>;
  powerKw: number;
  resident: boolean;
  zone: { region: string; province: string; municipality: string };
}

export const totalOf = (kwh: Record<Band, number>): number => kwh.F1 + kwh.F2 + kwh.F3;

/** Why an offer is left out; null = it can be compared. */
export type Exclusion =
  | 'not_domestic'
  | 'residence'
  | 'not_fixed'
  | 'indexed'
  | 'bundle_only'
  | 'no_switch'
  | 'not_valid_now'
  | 'zone'
  | 'consumption'
  | 'power'
  | 'bands'
  | 'regulated_ppe'
  | 'dispatch'
  | 'unpriced';

/** Whether a fixed-price offer applies to the household now. A 0 limit means none (as the portal uses it). */
export function exclusion(o: Offer, h: Household, now: UnixSeconds): Exclusion | null {
  if (o.customer !== '01') return 'not_domestic';
  if (o.residence === (h.resident ? '02' : '01')) return 'residence';
  if (o.type !== '01') return 'not_fixed';
  if (o.indexed) return 'indexed';
  if (!o.single) return 'bundle_only';
  if (!o.contractCases.some((c) => c === '01' || c === '99')) return 'no_switch';
  if (!(o.validFrom <= now && now <= o.validTo)) return 'not_valid_now';
  if (o.zones && !o.zones.regions.includes(h.zone.region) && !o.zones.provinces.includes(h.zone.province) && !o.zones.municipalities.includes(h.zone.municipality)) {
    return 'zone';
  }
  const kwh = totalOf(h.kwh);
  if ((o.consumption.min ?? 0) > kwh || ((o.consumption.max ?? 0) > 0 && o.consumption.max! < kwh)) return 'consumption';
  if ((o.power.min ?? 0) > h.powerKw || ((o.power.max ?? 0) > 0 && o.power.max! < h.powerKw)) return 'power';
  if (!['01', '03', '91'].includes(o.bands)) return 'bands';
  if (o.regulated.includes('02')) return 'regulated_ppe';
  if (o.dispatch.length === 0 || o.dispatch.some((d) => !['13', '14', '99'].includes(d.code))) return 'dispatch';
  return null;
}

/**
 * Codes of FASCIA_COMPONENTE that price a band, by the offer's TIPOLOGIA_FASCE: in a single-rate
 * offer 01 is every band; with F1/F23 (91) 01 is F1 and 91 the rest.
 */
function bandCodes(bandsType: string, band: Band): string[] {
  if (bandsType === '01') return ['01'];
  if (bandsType === '91') return band === 'F1' ? ['01'] : ['91'];
  return { F1: ['01', '92', '93'], F2: ['02', '91', '93'], F3: ['03', '91', '92'] }[band];
}
const DISCOUNT_GROUPS: Record<string, Band[]> = { '11': ['F1'], '12': ['F2'], '13': ['F3'], '91': ['F2', 'F3'], '92': ['F1', 'F3'], '93': ['F1', 'F2'] };

/** The 12 months of the first year of supply: calendar month (1–12) and year, from `start`. */
export function firstYear(start: { year: number; month: number }): { year: number; month: number }[] {
  return Array.from({ length: 12 }, (_, i) => {
    const m = start.month - 1 + i;
    return { year: start.year + Math.floor(m / 12), month: (m % 12) + 1 };
  });
}

function covers(period: Period, index: number, month: { year: number; month: number }): boolean {
  if ('months' in period) return index < period.months;
  if ('until' in period) return month.year * 12 + month.month <= period.until.year * 12 + period.until.month;
  return period.calendarMonths.includes(month.month);
}

/** Share of the first year a period covers. */
function yearShare(period: Period | undefined, months: { year: number; month: number }[]): number {
  if (!period) return 1;
  return months.filter((m, i) => covers(period, i, m)).length / 12;
}

/**
 * The intervals of a component that price `band` in month `index`, most specific first: for the band
 * and the month's period, for the band, without a band for the month's period, then the "default"
 * interval (no band, no period). Several only when they are consumption tiers.
 */
function applicable(intervals: PriceInterval[], band: Band | null, bandsType: string, index: number, month: { year: number; month: number }): PriceInterval[] {
  const codes = band === null ? [] : bandCodes(bandsType, band);
  const specific = intervals.filter((i) => i.band !== undefined && codes.includes(i.band));
  const generic = intervals.filter((i) => i.band === undefined);
  for (const pool of [specific, generic]) {
    const inPeriod = pool.filter((i) => i.period && covers(i.period, index, month));
    if (inPeriod.length > 0) return inPeriod;
    const always = pool.filter((i) => !i.period);
    if (always.length > 0) return always;
  }
  return [];
}

/** Average €/kWh over a year's `kwh` of a set of intervals with progressive consumption tiers. */
function tieredPrice(intervals: PriceInterval[], kwh: number): number | null {
  if (intervals.length === 0) return null;
  const tiers = intervals.filter((i) => i.fromKwh !== undefined || i.toKwh !== undefined);
  const flat = intervals.find((i) => i.fromKwh === undefined && i.toKwh === undefined);
  if (tiers.length === 0) return flat!.price;
  if (!(kwh > 0)) return flat?.price ?? tiers[0]!.price;
  let covered = 0;
  let cost = 0;
  for (const t of tiers) {
    const lo = Math.max(0, (t.fromKwh ?? 0) - (t.fromKwh ? 1 : 0));
    const hi = t.toKwh && t.toKwh > 0 ? t.toKwh : Infinity;
    const part = Math.max(0, Math.min(kwh, hi) - lo);
    covered += part;
    cost += part * t.price;
  }
  const rest = Math.max(0, kwh - covered);
  cost += rest * (flat?.price ?? tiers.at(-1)!.price);
  return cost / kwh;
}

/** The regulated values of the portal's parameters file the comparison uses. */
export interface RegulatedParams {
  cdispd: number;
  dispbt: number;
  pcv: number;
  network: { perYear: number; perKw: number; perKwh: number };
  system: { perKwh: number; perYear: number };
  excise: number;
  vat: number;
}

export function regulatedParams(p: Map<string, number>, h: Pick<Household, 'resident' | 'powerKw'>): RegulatedParams {
  const get = (name: string) => {
    const v = p.get(name);
    if (v === undefined) throw new Error(`Portale Offerte parameter ${name} missing`);
    return v;
  };
  return {
    cdispd: get('cdispd'),
    dispbt: get('dispbt_d'),
    pcv: get('pcv_c'),
    network: { perYear: get('sigma1'), perKw: get('sigma2') + get('uc6s_d'), perKwh: get('sigma3') + get('uc3') + get('uc6p_d') },
    system: h.resident
      ? { perKwh: get('asos_dr') + get('arim_dr'), perYear: 0 }
      : { perKwh: get('asos_dnr_v') + get('arim_dnr_v'), perYear: get('asos_dnr_f') + get('arim_dnr_f') },
    // Residents up to 3 kW are exempt for part of a small consumption: not modelled, the full rate is used.
    excise: h.resident ? get(h.powerKw > 3 ? 'acc_c_r_h' : 'acc_c_r_l') : get('acc_c_nr'),
    vat: get('iva_c'),
  };
}

/** Discount conditions counted: none, electronic bill, online account, electronic bill with direct debit. */
const EASY_CONDITIONS = new Set(['00', '01', '02', '03']);

export interface YearCost {
  /** The supplier's energy price (all €/kWh components), fixed and power charges, one-off charges, PCV. */
  energy: number;
  fixed: number;
  /** Dispatching: the regulated CdispD (the same for every domestic offer) plus the supplier's own. */
  dispatch: number;
  discounts: number;
  /** Transport, system charges and excise: the same for every offer. */
  regulated: number;
  vat: number;
  total: number;
  /** Names of the discounts counted. */
  discountNames: string[];
  /** The supplier's price per kWh in each band and its fixed charges a year (with power), in the first month. */
  eurPerKwh: Record<Band, number>;
  fixedPerYear: number;
}

/**
 * Yearly bill of a fixed-price offer for the household in its first year, from `start`: the supplier's
 * prices, the regulated charges in force, VAT. Discounts count when they have no condition or one the
 * household meets without effort (electronic bill, direct debit); null when the offer cannot be priced.
 */
export function offerCost(o: Offer, h: Household, r: RegulatedParams, start: { year: number; month: number }): YearCost | null {
  const months = firstYear(start);
  const total = totalOf(h.kwh);
  let energy = 0;
  let fixed = 0;
  const eurPerKwh: Record<Band, number> = { F1: 0, F2: 0, F3: 0 };
  let fixedPerYear = 0;
  for (const c of o.components) {
    if (c.macroarea === '06' && c.optional) continue;
    const perKwh = c.intervals.filter((i) => i.unit === '03');
    const perYear = c.intervals.filter((i) => i.unit === '01');
    const perKw = c.intervals.filter((i) => i.unit === '02');
    const once = c.intervals.filter((i) => i.unit === '05');
    if (perKwh.length + perYear.length + perKw.length + once.length < c.intervals.length) return null;
    for (const [index, month] of months.entries()) {
      for (const band of BANDS) {
        if (perKwh.length === 0) break;
        const price = tieredPrice(applicable(perKwh, band, o.bands, index, month), total);
        if (price === null) return null;
        energy += (h.kwh[band] / 12) * price;
        if (index === 0) eurPerKwh[band] += price;
      }
      const year = applicable(perYear, null, o.bands, index, month);
      const kw = applicable(perKw, null, o.bands, index, month);
      const monthFixed = (year[0]?.price ?? 0) + (kw[0]?.price ?? 0) * h.powerKw;
      fixed += monthFixed / 12;
      if (index === 0) fixedPerYear += monthFixed;
    }
    for (const i of once) fixed += i.price;
  }
  if (energy <= 0) return null;
  if (o.regulated.includes('01')) {
    fixed += r.pcv;
    fixedPerYear += r.pcv;
  }
  let dispatch = 0;
  for (const d of o.dispatch) {
    if (d.code === '14') dispatch += r.cdispd * total;
    else if (d.code === '99') dispatch += (d.value ?? 0) * total;
    else if (d.code === '13') dispatch += r.dispbt;
  }

  let discountsTaxed = 0;
  let discountsUntaxed = 0;
  const discountNames: string[] = [];
  for (const s of o.discounts) {
    if (!EASY_CONDITIONS.has(s.condition) || s.validity === '03') continue;
    if (s.targets.some((t) => Number(t) >= 1 && Number(t) <= 10)) continue; // on regulated charges: not modelled
    const share = yearShare(s.period, months);
    const bands = s.targets.flatMap((t) => DISCOUNT_GROUPS[t] ?? []);
    const kwh = bands.length > 0 ? bands.reduce((a, b) => a + h.kwh[b], 0) : total;
    let amount = 0;
    for (const p of s.prices) {
      if ((p.fromKwh ?? 0) > total || ((p.toKwh ?? 0) > 0 && p.toKwh! < total)) continue;
      if (p.unit === '01') amount += p.price * share;
      else if (p.unit === '02') amount += p.price * h.powerKw * share;
      else if (p.unit === '03') amount += p.price * kwh * share;
      else if (p.unit === '05') amount += p.price;
      else if (p.unit === '06') amount += (p.price / 100) * energy * (kwh / total) * share;
    }
    if (amount <= 0) continue;
    discountNames.push(s.name);
    if (s.vat) discountsTaxed += amount;
    else discountsUntaxed += amount;
  }

  const regulated = r.network.perYear + r.network.perKw * h.powerKw + (r.network.perKwh + r.system.perKwh + r.excise) * total + r.system.perYear;
  const taxable = Math.max(0, energy + fixed + dispatch + regulated - discountsTaxed);
  const vat = taxable * r.vat;
  return {
    energy,
    fixed,
    dispatch,
    discounts: discountsTaxed + discountsUntaxed,
    regulated,
    vat,
    total: taxable + vat - discountsUntaxed,
    discountNames,
    eurPerKwh,
    fixedPerYear,
  };
}

/** The household's current fixed-price tariff on the same basis: its energy price by band and its yearly fixed charges. */
export function currentCost(prices: { eurPerKwh: Record<Band, number>; fixedPerYear: number }, h: Household, r: RegulatedParams): YearCost {
  const total = totalOf(h.kwh);
  const energy = BANDS.reduce((sum, b) => sum + h.kwh[b] * prices.eurPerKwh[b], 0);
  const dispatch = r.cdispd * total;
  const regulated = r.network.perYear + r.network.perKw * h.powerKw + (r.network.perKwh + r.system.perKwh + r.excise) * total + r.system.perYear;
  const taxable = energy + prices.fixedPerYear + dispatch + regulated;
  const vat = taxable * r.vat;
  return { energy, fixed: prices.fixedPerYear, dispatch, discounts: 0, regulated, vat, total: taxable + vat, discountNames: [], eurPerKwh: prices.eurPerKwh, fixedPerYear: prices.fixedPerYear };
}
