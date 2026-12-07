/**
 * Figures of one calendar day (00–24, local) for the room-modulation test (modulation-test.ts), and the
 * morning email that compares a test day with what the previous settings would have done at the same
 * outdoor temperature.
 *
 * The comparison has two parts:
 * - a straight line per quantity (heat, electricity) against the mean outdoor temperature, fitted on the
 *   baseline days before the test: it takes the weather out of the comparison;
 * - the two baseline days with curve 0.20 closest in outdoor temperature, for what a line cannot give
 *   (cycles, room sensor).
 */
import { detectCycles, summarizeCycles } from '../analytics/cycles.ts';
import { mean } from '../analytics/degree-days.ts';
import { cop, integrateKwh } from '../analytics/energy.ts';
import { clampFlowTemp, requiredFlowTemp } from '../analytics/heating-curve.ts';
import { compressorOn } from '../analytics/process-row.ts';
import { HOME_TIME_ZONE, reportWindow } from '../analytics/time.ts';
import type { Interval } from '../analytics/types.ts';
import { nextDate } from '../report/build.ts';
import { MAX_GAP_SEC, MIN_COVERAGE } from '../report/daily.ts';
import type { Db } from '../store/db.ts';
import { seriesRaw } from '../store/queries.ts';

/** Baseline days: from here to the day before the test (with the curve at 0.2275 until 30 Nov, 0.20 after). */
export const BASELINE_FROM = '2026-11-21';
/** Days left out of the baseline: 2 Dec 2026, electric heater downstairs from 8 to 15 (NOTES.md). */
export const BASELINE_EXCLUDED: readonly string[] = ['2026-12-02'];
/** First full day with the curve at 0.20: the reference days for cycles and room sensor start here. */
export const CURVE_020_FROM = '2026-12-01';
/** Flow limits of the circuit (Hc1MinFlowTempDesired, Hc1MaxFlowTempDesired, read on 14 Nov 2026). */
const MIN_FLOW = 20;
const MAX_FLOW = 35;
/**
 * Mean room deviation needed to give the correction per degree. A per-minute regression is not used: on the
 * baseline days, without any modulation, it gave anything from −0.6 to +2 °C per °C, from rounding alone.
 */
const MIN_GAIN_DEVIATION = 0.1;

const COLUMNS = ['flowSetpoint', 'outdoorTemp', 'compressorModulation', 'electricPower', 'thermalPower', 'roomTemp'] as const;

/** ZONE 1 setpoint and heating curve in force on a day. */
export interface CurveSettings {
  setpoint: number;
  curve: number;
}

export interface DayMetrics {
  date: string;
  window: Interval;
  /** Share of the day covered by readings (0–1). */
  coverage: number;
  /** Open-Meteo mean (at least 20 hours), else the mean of the outdoor sensor. */
  meanOutdoor: number | null;
  thermalKwh: number | null;
  /** Compressor only, as the heat pump reports it (the controller counter is `counterKwh`). */
  electricKwh: number | null;
  cop: number | null;
  /** Step of the controller counter for this day (1 kWh resolution), from the next morning's report. */
  counterKwh: number | null;
  /** Compressor starts in the day. */
  starts: number;
  avgCycleMin: number | null;
  minCycleMin: number | null;
  /** VRC 700 room sensor (next to the front door). */
  room: { mean: number; min: number; max: number } | null;
  /** Mean flow requested by the controller, minutes with a request only. */
  request: number | null;
  /**
   * Request expected from the heating curve alone with `settings` (no room correction), same minutes.
   * `request - curveRequest` is what the room modulation adds or takes away.
   */
  curveRequest: number | null;
  /** Mean of room sensor minus setpoint, same minutes (only with `settings`). */
  deviation: number | null;
  /** Mean correction divided by mean deviation, when the deviation is at least 0.1 °C: °C of flow per °C of room. */
  gain: number | null;
  /** Minutes in the low regime (`low_regime` events overlapping the day). */
  lowRegimeMin: number;
}

/**
 * Figures of the local calendar day `date`; `settings` gives the curve to compare the request with, fixed or
 * per minute (the test changed its day temperature on its first day).
 */
export function dayMetrics(db: Db, date: string, settings: CurveSettings | ((ts: number) => CurveSettings) | null, timeZone: string = HOME_TIME_ZONE): DayMetrics {
  // reportWindow(next day, 0 h) = from 00:00 of `date` to 00:00 of the next day (23 or 25 hours on DST days).
  const window = reportWindow(nextDate(date), timeZone, 0);
  const available = new Set((db.prepare('PRAGMA table_info(process)').all() as { name: string }[]).map((c) => c.name));
  const cols = COLUMNS.filter((c) => available.has(c));
  const raw = seriesRaw(db, 'process', cols, window.start, window.end);
  const col = (c: (typeof COLUMNS)[number]) => raw.values[c] ?? raw.ts.map(() => null);
  const ts = raw.ts;
  const electric = integrateKwh(ts.map((t, i) => ({ ts: t, kw: col('electricPower')[i] ?? null })), MAX_GAP_SEC);
  const thermal = integrateKwh(ts.map((t, i) => ({ ts: t, kw: col('thermalPower')[i] ?? null })), MAX_GAP_SEC);
  const length = window.end - window.start;
  const coverage = Math.min(1, electric.coveredSec / length);
  const complete = coverage >= MIN_COVERAGE;

  const on = ts.map((t, i) => ({
    ts: t,
    on: compressorOn({ compressorModulation: col('compressorModulation')[i] ?? null, electricPower: col('electricPower')[i] ?? null }),
  }));
  // Starts inside the day: a cycle already running at midnight belongs to the day before.
  const first = on[0];
  const cycles = detectCycles(on, MAX_GAP_SEC).filter((c) => !(first?.on === true && c.start === first.ts));
  const summary = summarizeCycles(cycles);

  const rooms = col('roomTemp').filter((v): v is number => v !== null);
  const room = rooms.length > 0 ? { mean: rooms.reduce((a, b) => a + b, 0) / rooms.length, min: Math.min(...rooms), max: Math.max(...rooms) } : null;

  const requests: number[] = [];
  const curveRequests: number[] = [];
  const deviations: number[] = [];
  const corrections: number[] = [];
  ts.forEach((t, i) => {
    const request = col('flowSetpoint')[i] ?? null;
    const outdoor = col('outdoorTemp')[i] ?? null;
    if (request === null || request <= 0) return;
    requests.push(request);
    if (settings === null || outdoor === null) return;
    const s = typeof settings === 'function' ? settings(t) : settings;
    const expected = clampFlowTemp(requiredFlowTemp(s.curve, s.setpoint, outdoor), MIN_FLOW, MAX_FLOW);
    curveRequests.push(expected);
    const roomNow = col('roomTemp')[i] ?? null;
    if (roomNow === null) return;
    deviations.push(roomNow - s.setpoint);
    corrections.push(request - expected);
  });

  const weather = db.prepare('SELECT temp FROM weather WHERE ts >= ? AND ts < ?').all(window.start, window.end) as { temp: number }[];
  const meanOutdoor = weather.length >= 20 ? mean(weather.map((w) => w.temp)) : mean(col('outdoorTemp'));
  const counter = db.prepare(`SELECT json_extract(data, '$.counterDay.kwh') AS kwh, json_extract(data, '$.counterDay.powerCut') AS cut FROM daily_reports WHERE date = ?`).get(nextDate(date)) as
    | { kwh: number | null; cut: number | null }
    | undefined;
  const lowRegime = db
    .prepare(`SELECT ts, ts_end AS tsEnd FROM events WHERE kind = 'low_regime' AND ts < ? AND ts_end > ?`)
    .all(window.end, window.start) as { ts: number; tsEnd: number }[];

  return {
    date,
    window,
    coverage,
    meanOutdoor,
    thermalKwh: complete ? thermal.kwh : null,
    electricKwh: complete ? electric.kwh : null,
    cop: complete ? cop(thermal.kwh, electric.kwh) : null,
    counterKwh: counter && !counter.cut ? (counter.kwh ?? null) : null,
    starts: cycles.length,
    avgCycleMin: summary.avgSec === null ? null : summary.avgSec / 60,
    minCycleMin: summary.minSec === null ? null : summary.minSec / 60,
    room,
    request: average(requests),
    curveRequest: average(curveRequests),
    deviation: average(deviations),
    gain: gainOf(average(deviations), average(corrections)),
    lowRegimeMin: lowRegime.reduce((s, r) => s + (Math.min(r.tsEnd, window.end) - Math.max(r.ts, window.start)) / 60, 0),
  };
}

/** Straight line y = a + b·x by least squares; `null` with fewer than 3 points or no spread in x. */
export interface Line {
  a: number;
  b: number;
  n: number;
}

export function fitLine(points: readonly [number, number][]): Line | null {
  const n = points.length;
  if (n < 3) return null;
  const mx = points.reduce((s, p) => s + p[0], 0) / n;
  const my = points.reduce((s, p) => s + p[1], 0) / n;
  const sxx = points.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
  if (sxx === 0) return null;
  const b = points.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / sxx;
  return { a: my - b * mx, b, n };
}

export interface Baseline {
  days: DayMetrics[];
  thermal: Line | null;
  electric: Line | null;
  counter: Line | null;
}

/** Baseline days from BASELINE_FROM to the day before `testStartDate`, complete days only. */
export function baseline(db: Db, testStartDate: string, timeZone: string = HOME_TIME_ZONE): Baseline {
  const days: DayMetrics[] = [];
  for (let d = BASELINE_FROM; d < testStartDate; d = nextDate(d)) {
    if (BASELINE_EXCLUDED.includes(d)) continue;
    const curve = d >= CURVE_020_FROM ? 0.2 : 0.227518;
    const m = dayMetrics(db, d, { setpoint: 17.5, curve }, timeZone);
    if (m.coverage >= MIN_COVERAGE && m.meanOutdoor !== null) days.push(m);
  }
  const points = (pick: (m: DayMetrics) => number | null) =>
    days.flatMap((m): [number, number][] => {
      const y = pick(m);
      return y === null ? [] : [[m.meanOutdoor!, y]];
    });
  return { days, thermal: fitLine(points((m) => m.thermalKwh)), electric: fitLine(points((m) => m.electricKwh)), counter: fitLine(points((m) => m.counterKwh)) };
}

const at = (line: Line | null, x: number | null) => (line === null || x === null ? null : line.a + line.b * x);

/** The two baseline days with curve 0.20 closest in mean outdoor temperature. */
export function similarDays(base: Baseline, meanOutdoor: number | null): DayMetrics[] {
  if (meanOutdoor === null) return [];
  return base.days
    .filter((d) => d.date >= CURVE_020_FROM)
    .sort((x, y) => Math.abs(x.meanOutdoor! - meanOutdoor) - Math.abs(y.meanOutdoor! - meanOutdoor))
    .slice(0, 2)
    .sort((x, y) => (x.date < y.date ? -1 : 1));
}

export interface DayComparison {
  day: DayMetrics;
  /** Index of the day in the test, from 1. */
  index: number;
  expectedThermal: number | null;
  expectedElectric: number | null;
  expectedCounter: number | null;
  similar: DayMetrics[];
}

export function compareDay(day: DayMetrics, index: number, base: Baseline): DayComparison {
  return {
    day,
    index,
    expectedThermal: at(base.thermal, day.meanOutdoor),
    expectedElectric: at(base.electric, day.meanOutdoor),
    expectedCounter: at(base.counter, day.meanOutdoor),
    similar: similarDays(base, day.meanOutdoor),
  };
}

// --- email ------------------------------------------------------------------------------------

const fmt = (v: number | null, digits = 1) =>
  v === null ? 'n/d' : new Intl.NumberFormat('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
const signed = (v: number | null, digits = 1) => (v === null ? 'n/d' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v), digits)}`);
const pct = (actual: number | null, expected: number | null) =>
  actual === null || expected === null || expected <= 0 ? '' : ` (${signed(((actual - expected) / expected) * 100, 0)} %)`;

export function dayLabel(date: string): string {
  return new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${date}T12:00:00Z`));
}

function shortLabel(date: string): string {
  return new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(new Date(`${date}T12:00:00Z`));
}

/** Lines describing one test day against the baseline, in Italian. */
export function describeDay(c: DayComparison, setpoint: string): string[] {
  const d = c.day;
  const lines = [
    `${dayLabel(d.date)}: esterna media ${fmt(d.meanOutdoor)} °C${d.coverage < MIN_COVERAGE ? ` (giorno incompleto: dati per il ${fmt(d.coverage * 100, 0)} % delle ore, energia non confrontabile)` : ''}.`,
    '',
    'Energia (attesa = assetto di prima alla stessa temperatura esterna):',
    `- calore prodotto: ${fmt(d.thermalKwh)} kWh, atteso ${fmt(c.expectedThermal)}${pct(d.thermalKwh, c.expectedThermal)}`,
    `- elettricità, solo compressore: ${fmt(d.electricKwh)} kWh, attesa ${fmt(c.expectedElectric)}${pct(d.electricKwh, c.expectedElectric)}`,
    `- elettricità, contatore della centralina (±1 kWh): ${fmt(d.counterKwh, 0)} kWh, attesa ${fmt(c.expectedCounter)}`,
    `- COP: ${fmt(d.cop, 2)}${c.expectedThermal !== null && c.expectedElectric !== null && c.expectedElectric > 0 ? `, atteso ${fmt(c.expectedThermal / c.expectedElectric, 2)}` : ''}`,
    '',
    'Compressore:',
    `- ${d.starts} avvii, ciclo medio ${fmt(d.avgCycleMin, 0)} min, il più corto ${fmt(d.minCycleMin, 0)} min${d.lowRegimeMin > 0 ? `, ${fmt(d.lowRegimeMin, 0)} min in regime basso` : ''}`,
    '',
    'Regolazione:',
    `- sensore della VRC 700: media ${fmt(d.room?.mean ?? null, 2)} °C (min ${fmt(d.room?.min ?? null, 2)}, max ${fmt(d.room?.max ?? null, 2)}), setpoint ${setpoint}, scarto medio ${signed(d.deviation, 2)} °C`,
    `- mandata richiesta: media ${fmt(d.request)} °C; la curva da sola chiederebbe ${fmt(d.curveRequest)} °C, quindi la modulazione ${d.request !== null && d.curveRequest !== null ? `ha ${d.request >= d.curveRequest ? 'aggiunto' : 'tolto'} in media ${fmt(Math.abs(d.request - d.curveRequest))} °C` : 'non è misurabile'}`,
    d.gain === null
      ? '- correzione per grado di scarto: non stimabile (scarto medio sotto 0,1 °C)'
      : `- correzione per grado di scarto: ${signed(d.gain)} °C di mandata per ogni grado del sensore sopra il setpoint`,
  ];
  if (c.similar.length > 0) {
    lines.push('', 'Giorni di riferimento con curva 0,20 e temperatura simile:');
    for (const s of c.similar) {
      lines.push(
        `- ${dayLabel(s.date)}: esterna ${fmt(s.meanOutdoor)} °C, calore ${fmt(s.thermalKwh)} kWh, compressore ${fmt(s.electricKwh)} kWh, COP ${fmt(s.cop, 2)}, ${s.starts} avvii (medio ${fmt(s.avgCycleMin, 0)} min), sensore ${fmt(s.room?.mean ?? null, 2)} °C`,
      );
    }
  }
  return lines;
}

/** Summary lines over all the test days (last email). */
export function describeSummary(days: readonly DayComparison[]): string[] {
  const sum = (pick: (c: DayComparison) => number | null) => {
    const values = days.map(pick);
    return values.some((v) => v === null) ? null : (values as number[]).reduce((a, b) => a + b, 0);
  };
  const electric = sum((c) => c.day.electricKwh);
  const expectedElectric = sum((c) => c.expectedElectric);
  const thermal = sum((c) => c.day.thermalKwh);
  const expectedThermal = sum((c) => c.expectedThermal);
  const counter = sum((c) => c.day.counterKwh);
  const expectedCounter = sum((c) => c.expectedCounter);
  return [
    `Totale dei ${days.length} giorni:`,
    `- calore prodotto: ${fmt(thermal)} kWh, atteso ${fmt(expectedThermal)}${pct(thermal, expectedThermal)}`,
    `- elettricità, solo compressore: ${fmt(electric)} kWh, attesa ${fmt(expectedElectric)}${pct(electric, expectedElectric)}`,
    `- elettricità, contatore: ${fmt(counter, 0)} kWh, attesa ${fmt(expectedCounter)}${pct(counter, expectedCounter)}`,
    `- sensore della VRC 700, media dei giorni: ${fmt(mean(days.map((c) => c.day.room?.mean ?? null)), 2)} °C`,
  ];
}

/** Baseline in one line, for the end of the emails. */
export function describeBaseline(base: Baseline): string {
  const first = base.days[0]?.date;
  const last = base.days.at(-1)?.date;
  const range = first && last ? `${shortLabel(first)} – ${shortLabel(last)}` : 'nessun giorno';
  return (
    `Atteso calcolato su ${base.days.length} giorni dell'assetto di prima (${range}, senza il 2 dicembre della stufetta): ` +
    `calore ${line(base.thermal)}, compressore ${line(base.electric)} kWh al giorno, con T la temperatura esterna media.`
  );
}

const line = (l: Line | null) => (l === null ? 'n/d' : `${fmt(l.a)} ${l.b < 0 ? '−' : '+'} ${fmt(Math.abs(l.b), 2)} × T`);

const average = (values: readonly number[]) => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length);

function gainOf(deviation: number | null, correction: number | null): number | null {
  if (deviation === null || correction === null || Math.abs(deviation) < MIN_GAIN_DEVIATION) return null;
  return correction / deviation;
}

