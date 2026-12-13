import { addDays, daysOf, type Span } from '../period';
import { drawChart, type Line } from '../lib/charts';
import { $, api, card, dayName, duration, el, fmt, withUnit } from '../lib/dom';
import { shown } from '../lib/state';
import type { DailyReport, PeriodSummary, Series, StoredEvent } from '../lib/types';

/** Riscaldamento (aroTHERM): totals of the period, charts, days. The parameters come with "Adesso" (sections/overview.ts). */

const CHARTS: { id: string; lines: Line[] }[] = [
  {
    id: 'chart-temp',
    lines: [
      { key: 'flowTemp', color: '--flow' },
      { key: 'returnTemp', color: '--return' },
      { key: 'flowCorrected', color: '--corrected', dashed: true },
      { key: 'flowSetpoint', color: '--setpoint', dashed: true },
      { key: 'outdoorTemp', color: '--outdoor' },
    ],
  },
  { id: 'chart-power', lines: [{ key: 'electricPower', color: '--electric' }, { key: 'thermalPower', color: '--thermal' }] },
  { id: 'chart-mod', lines: [{ key: 'compressorModulation', color: '--modulation' }] },
];

/** Containers of the charts of the section, to remove them when it leaves the screen. */
export const HEATING_CHARTS = CHARTS.map((c) => c.id);

async function loadCharts(span: Span): Promise<void> {
  const cols = CHARTS.flatMap((c) => c.lines.map((l) => l.key)).join(',');
  try {
    const [series, changes] = await Promise.all([
      api<Series>(`/api/series?cols=${cols}&from=${span.from}&to=${span.to}`),
      api<StoredEvent[]>(`/api/events?kinds=setting_change&from=${span.from}&to=${span.to}`),
    ]);
    if (span !== shown) return;
    for (const c of CHARTS) drawChart(c.id, c.lines, series, changes, span);
  } catch (err) {
    if (span !== shown) return;
    for (const id of HEATING_CHARTS) $(id).replaceChildren(el('p', `Errore: ${(err as Error).message}`, 'empty'));
  }
}

/** Everything of the section for a span: totals, charts, days. */
export async function loadHeating(span: Span): Promise<void> {
  await Promise.all([loadTotals(span), loadCharts(span), loadDays(span)]);
}

export const shortDay = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit' });
export const dayLabel = (date: string) => shortDay.format(new Date(`${date}T12:00:00`));
export const hoursText = (sec: number) => (sec >= 48 * 3600 ? `${fmt(sec / 3600, 0)} h` : duration(sec));

export const YIELD_SOURCE: Record<string, string> = {
  display: 'come il display del modulo',
  power: 'dalla potenza termica',
  mixed: 'dal display del modulo e, dove manca, dalla potenza termica',
};

export function renderTotals(s: PeriodSummary): void {
  const c = s.counter;
  const range = c.first && c.last ? (c.first === c.last ? dayLabel(c.first) : `${dayLabel(c.first)}–${dayLabel(c.last)}`) : '';
  const counterSub =
    c.days === 0
      ? 'nessun giorno intero nel periodo: il contatore della centralina conta a giorni'
      : `${c.days === 1 ? '1 giorno intero' : `${c.days} giorni interi`}, ${range}` +
        (c.withValue < c.days ? ` · ${c.withValue} con il dato` : '') +
        (c.powerCuts > 0 ? ' · con interruzioni di corrente' : '');
  const electric = card('Energia elettrica (contatore)', c.kwh === null ? '—' : `${fmt(c.kwh, 0)} kWh`, counterSub);
  electric.classList.add('electric');

  const thermal = card('Resa termica', withUnit(s.yieldKwh, 'kWh'), s.yieldSource === null ? 'nessun dato' : YIELD_SOURCE[s.yieldSource]);
  thermal.classList.add('thermal');

  let copSub: string;
  if (s.cop !== null && s.model !== null && s.electricKwh !== null) {
    const compressor = s.model.perCompressorKwh > 0 ? `${fmt(s.compressorKwh)} × ${fmt(1 + s.model.perCompressorKwh, 2)}` : fmt(s.compressorKwh);
    copSub = `su ≈ ${fmt(s.electricKwh)} kWh elettrici stimati: compressore ${compressor} + fissi ${fmt(s.model.fixedKw * 1000, 0)} W × ${fmt(s.hours, s.hours < 10 ? 1 : 0)} h`;
  } else if (s.compressorKwh !== null && s.coverage < 0.9) {
    copSub = `letture per il ${fmt(s.coverage * 100, 0)}% del periodo: stima non calcolata`;
  } else if (s.model === null) {
    copSub = 'serve almeno un giorno del contatore per stimare i consumi a fermo';
  } else {
    copSub = 'mancano i dati di potenza o di resa';
  }
  const copCard = card('COP stimato', s.cop === null ? '—' : `≈ ${fmt(s.cop)}`, copSub);

  const running = card('Compressore acceso', s.runningSec === null ? '—' : hoursText(s.runningSec), s.runningShare === null ? undefined : `${fmt(s.runningShare * 100, 0)}% del tempo`);

  const cy = s.cycles;
  const details: string[] = [];
  // A cycle with a gap in the readings has no trustworthy duration: say on how many the figures rest.
  if (cy.avgSec !== null) details.push(`durata media ${duration(cy.avgSec)}${cy.completeCount < cy.count ? ` (su ${cy.completeCount} completi)` : ''}`);
  if (cy.minSec !== null) details.push(`più corto ${duration(cy.minSec)}`);
  if (cy.completeCount > 0) details.push(cy.short === 0 ? 'nessuno sotto i 15 min' : `${cy.short} sotto i 15 min`);
  const cycles = card('Cicli', String(cy.count), details.length > 0 ? details.join(' · ') : undefined);

  const flow = card('Mandata media', withUnit(s.meanFlowRunning, '°C'), 'a compressore acceso');
  const outdoor = card(
    'Esterna media',
    withUnit(s.meanOutdoor, '°C'),
    s.degreeDays === null ? undefined : `${fmt(s.degreeDays)} gradi-giorno${s.meanOutdoorSource === 'sensor' ? ' · dalla sonda' : ''}`,
  );

  $('totals').replaceChildren(electric, thermal, copCard, running, cycles, flow, outdoor);
  $('totals-note').textContent =
    s.compressorKwh !== null && s.coverage < 0.9 ? `Letture per il ${fmt(s.coverage * 100, 0)}% del periodo: i totali sono parziali.` : '';
}

export async function loadTotals(span: Span): Promise<void> {
  try {
    const summary = await api<PeriodSummary>(`/api/summary?from=${span.from}&to=${span.to}`);
    if (span === shown) renderTotals(summary);
  } catch (err) {
    if (span === shown) $('totals').replaceChildren(el('p', `Errore: ${(err as Error).message}`, 'empty-note'));
  }
}

// --- daily reports -------------------------------------------------------------------------

/** Old setup, 1–8 November 2026: ~33 kWh in 8 days (brief), mean 10.3 °C and 77.5 degree-days (Open-Meteo). */
export const OLD_SETUP = { kwhPerDay: 33 / 8, meanOutdoor: 10.3, degreeDaysPerDay: 77.5 / 8, kwhPerDegreeDay: 33 / 77.5 };

export async function loadDays(span: Span): Promise<void> {
  const container = $('days');
  // One row per calendar day: the controller counter steps after midnight, so the report of day D
  // holds day D−1. The days of the period are in the reports from its first day to the day after its last.
  const { first, last } = daysOf(span);
  let reports: { day: string; r: DailyReport }[];
  try {
    const all = await api<{ date: string; data: DailyReport }[]>(`/api/daily?from=${first}&to=${addDays(last, 1)}`);
    reports = all.map(({ date, data }) => ({ day: data.counterDay?.date ?? date, r: data })).filter(({ day }) => day >= first && day <= last);
  } catch (err) {
    if (span === shown) container.replaceChildren(el('p', `Errore: ${(err as Error).message}`, 'empty-note'));
    return;
  }
  if (span !== shown) return;
  const table = el('table');
  const head = el('tr');
  for (const h of ['Giorno', 'T est.', 'Gradi-giorno', 'kWh el. (contatore)', 'kWh el./GG', 'Solo compressore', 'Cicli', 'Durata media', 'Più corto']) head.append(el('th', h));
  table.append(el('thead'), el('tbody'));
  table.tHead!.append(head);
  const body = table.tBodies[0]!;
  for (const { day: date, r } of reports) {
    const c = r.counterDay ?? null;
    const row = el('tr');
    const day = dayName.format(new Date(`${date}T12:00:00`));
    const compressorShare = c && c.kwh && c.compressorKwh !== null ? ` (${fmt((c.compressorKwh / c.kwh) * 100, 0)}%)` : '';
    for (const cell of [
      day,
      withUnit(c?.meanOutdoor ?? null, '°C'),
      fmt(c?.degreeDays ?? null),
      c?.kwh === null || c?.kwh === undefined ? '—' : `${fmt(c.kwh, 0)} ±1${c.powerCut ? ' (impianto spento per una parte del giorno)' : ''}`,
      fmt(c?.kwhPerDegreeDay ?? null, 2),
      `${fmt(c?.compressorKwh ?? null)}${compressorShare}`,
      String(r.cycles.count),
      duration(r.cycles.avgSec),
      duration(r.cycles.minSec),
    ]) {
      row.append(el('td', cell));
    }
    body.append(row);
  }
  const reference = el('tr', undefined, 'reference');
  for (const cell of [
    'Vecchio assetto (1–8 nov, media)',
    withUnit(OLD_SETUP.meanOutdoor, '°C'),
    fmt(OLD_SETUP.degreeDaysPerDay),
    fmt(OLD_SETUP.kwhPerDay),
    fmt(OLD_SETUP.kwhPerDegreeDay, 2),
    '—',
    '—',
    '—',
    '—',
  ]) {
    reference.append(el('td', cell));
  }
  body.append(reference);
  container.replaceChildren(table);
  container.append(
    el(
      'p',
      'kWh elettrici dal contatore della centralina (lo stesso del display e del vecchio assetto), risoluzione 1 kWh. "Solo compressore" è la somma della potenza istantanea: non conta standby e consumi sotto 0,1 kW. Cicli: finestra 08–08 che termina il giorno dopo.',
      'empty-note',
    ),
  );
  if (reports.length === 0) container.prepend(el('p', 'Nessun giorno completo nel periodo: i dati di un giorno arrivano con il report delle 8:00 del giorno dopo.', 'empty-note'));
}
