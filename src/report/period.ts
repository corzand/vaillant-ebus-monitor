/**
 * "Totali del periodo" of the dashboard: the figures of any span, from a zoom of minutes to a season.
 *
 * - Electric, reference: the controller counter, only on the whole local days inside the span. It steps
 *   once a day with the previous calendar day (1 kWh resolution), so a part of a day has no counter value.
 *   Read from the daily reports (`counterDay`), the same numbers as the days table.
 * - Yield: the heat pump's daily yield, the number on its module display (as the "Oggi" tile), followed
 *   through its increases and its reset to zero (`displayYield`). On the days without it, the
 *   `thermalPower` integral, which reads ~4 % lower.
 * - COP: yield ÷ estimated electric energy, the compressor-only integral plus what it misses (standby,
 *   compressor heating, pumps), with the model of the "Oggi" tile, learnt from the counter of the last
 *   days. Below the ratio on the compressor-only integral, which ignores those consumptions.
 *   The model has no per-start term yet: with the counter's 1 kWh resolution, telling it apart needs more days.
 * - Compressor time, cycles, flow: from the minute readings, as the daily report (cycles that start in the span).
 *
 * Long spans: from the minute readings a season is ~300,000 rows, close to a second and 500 MB on a PC
 * (benchmark of 16 Nov 2026), too much for the Pi 3. Every figure above is a sum, so it is stored per hour
 * (`hour_totals`, filled by the hourly job) and a span sums its hours, plus the partial hours at its edges
 * from the minute readings. Up to `RAW_SUMMARY_MAX_SEC` everything comes from the minute readings.
 */
import { DEFAULT_THRESHOLDS } from '../analytics/anomalies.ts';
import { detectCycles } from '../analytics/cycles.ts';
import { degreeDays } from '../analytics/degree-days.ts';
import { cop } from '../analytics/energy.ts';
import { compressorOn } from '../analytics/process-row.ts';
import { HOME_TIME_ZONE, localDate, localToUtc, reportWindow } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { transaction, type Db } from '../store/db.ts';
import { seriesRaw, type Series } from '../store/queries.ts';
import { nextDate } from './build.ts';
import { MAX_GAP_SEC, MIN_COVERAGE, type CounterDay, type DailyReport } from './daily.ts';
import { FORECAST_HISTORY_DAYS } from './forecast.ts';
import { energyModel, estimateElectricKwh, type EnergyModel } from './today.ts';

export const PERIOD_COLUMNS = ['electricPower', 'thermalPower', 'compressorModulation', 'flowTemp', 'outdoorTemp', 'yieldToday'] as const;
export type PeriodColumn = (typeof PERIOD_COLUMNS)[number];

/** Up to this span the totals come entirely from the minute readings (as the charts: `RAW_SERIES_MAX_SEC`). */
export const RAW_SUMMARY_MAX_SEC = 2 * 86_400;
/** Rows read before a stretch: whether the compressor was already running (a cycle started earlier). */
const LOOKBACK_SEC = 6 * 3600;
/** Rows read after a stretch: the reading that closes its last interval, the next value of the yield counter. */
const LOOKAHEAD_SEC = 3 * 3600;
/** Hourly weather values needed, as a share of the span's hours, to trust the Open-Meteo mean. */
const MIN_WEATHER_SHARE = 0.75;
/**
 * Bump when the computation or the columns of `hour_totals` change: the table is then rebuilt from the
 * readings still kept. 2: the yield follows the display counter (`yieldN` instead of `yieldSec`).
 */
export const HOUR_TOTALS_VERSION = 2;

/** Additive figures of a stretch of time: the figures of a span are the sums over its hours. */
export const TOTALS_KEYS = [
  /** Length of the stretch: 3600 for a whole hour. */
  'sec',
  'powerSec',
  'compressorKwh',
  'thermalSec',
  'thermalKwh',
  /** Readings of the display's daily yield in the stretch. */
  'yieldN',
  /** Increase of the display's daily yield. */
  'yieldKwh',
  'observedSec',
  'runningSec',
  'cycleStarts',
  'flowRunningSum',
  'flowRunningN',
  'outdoorSum',
  'outdoorN',
] as const;
export type Totals = Record<(typeof TOTALS_KEYS)[number], number>;
/** The totals of one UTC hour, or of the part of it inside a span. */
export type HourChunk = Totals & { hour: UnixSeconds };

const emptyTotals = (): Totals => Object.fromEntries(TOTALS_KEYS.map((k) => [k, 0])) as Totals;

/** A reading of the display's daily yield. */
export interface YieldReading {
  ts: UnixSeconds;
  kwh: number;
}

/** Local midnights in (from, to], ascending. */
export function localMidnights(from: UnixSeconds, to: UnixSeconds, timeZone: string = HOME_TIME_ZONE): UnixSeconds[] {
  const out: UnixSeconds[] = [];
  for (let date = nextDate(localDate(from, timeZone)); ; date = nextDate(date)) {
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    const midnight = localToUtc(y, m, d, 0, timeZone);
    if (midnight > to) return out;
    out.push(midnight);
  }
}

/**
 * The display's daily yield, from its two readings: every minute (`yieldToday`, process rows) and every
 * 15 minutes (`thermalYieldToday`, counters). The 15-minute one lags (9.8 kWh at 16:45 on 16 Nov 2026 while
 * the minute one was above 10.9): it is used only on a day before the first minute reading of that day,
 * since a lagging value after a fresher one would look like a reset.
 * `midnights`: the local midnights of the readings' range, ascending.
 */
export function displayYield(minute: readonly YieldReading[], quarter: readonly YieldReading[], midnights: readonly UnixSeconds[]): YieldReading[] {
  const dayOf = (ts: UnixSeconds) => {
    let lo = 0;
    let hi = midnights.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (midnights[mid]! <= ts) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const firstMinute = new Map<number, UnixSeconds>();
  for (const r of minute) if (!firstMinute.has(dayOf(r.ts))) firstMinute.set(dayOf(r.ts), r.ts);
  const early = quarter.filter((r) => {
    const first = firstMinute.get(dayOf(r.ts));
    return first === undefined || r.ts < first;
  });
  return [...early, ...minute].sort((a, b) => a.ts - b.ts);
}

/**
 * Totals of the readings in [from, to), by UTC hour. Each reading counts for the interval up to the next one
 * (at most `MAX_GAP_SEC`, as the reports' integrals) in the hour of its own timestamp, so the hours of a span
 * add up to the span. `rows`: sorted, from before `from` (a compressor already running did not start here)
 * to past `to` (the readings that close the last intervals). `closeAt`: the end of a span still going on,
 * up to which the last reading holds. `display`: the display's daily yield over the same range.
 */
export function hourTotals(rows: Series, from: UnixSeconds, to: UnixSeconds, closeAt?: UnixSeconds, display: readonly YieldReading[] = []): Map<UnixSeconds, HourChunk> {
  const out = new Map<UnixSeconds, HourChunk>();
  const chunk = (ts: UnixSeconds) => {
    const hour = Math.floor(ts / 3600) * 3600;
    let t = out.get(hour);
    if (!t) {
      t = { ...emptyTotals(), hour, sec: Math.min(to, hour + 3600) - Math.max(from, hour) };
      out.set(hour, t);
    }
    return t;
  };
  const inside = (ts: UnixSeconds) => ts >= from && ts < to;
  const v = (k: PeriodColumn, i: number) => rows.values[k]?.[i] ?? null;
  const n = rows.ts.length;
  const usable = (j: number) => j < n && (closeAt === undefined || rows.ts[j]! <= closeAt);
  let lastState: boolean | null = null;

  for (let i = 0; i < n; i++) {
    const ts = rows.ts[i]!;
    if (ts >= to) break;
    const on = compressorOn({ compressorModulation: v('compressorModulation', i), electricPower: v('electricPower', i) });
    if (ts < from) {
      if (on !== null) lastState = on;
      continue;
    }
    const t = chunk(ts);
    const next = usable(i + 1) ? rows.ts[i + 1]! : closeAt;
    const dt = next === undefined ? 0 : next - ts;
    const holds = dt > 0 && dt <= MAX_GAP_SEC;

    const power = v('electricPower', i);
    if (holds && power !== null) {
      t.powerSec += dt;
      t.compressorKwh += (power * dt) / 3600;
    }
    const thermal = v('thermalPower', i);
    if (holds && thermal !== null) {
      t.thermalSec += dt;
      t.thermalKwh += (thermal * dt) / 3600;
    }
    if (on !== null) {
      if (holds) {
        t.observedSec += dt;
        if (on) t.runningSec += dt;
      }
      // As detectCycles: a cycle starts at a reading "on" after a reading "off", or with no earlier reading.
      if (on && lastState !== true) t.cycleStarts++;
      lastState = on;
    }
    const flow = v('flowTemp', i);
    if (on === true && flow !== null) {
      t.flowRunningSum += flow;
      t.flowRunningN++;
    }
    const outdoor = v('outdoorTemp', i);
    if (outdoor !== null) {
      t.outdoorSum += outdoor;
      t.outdoorN++;
    }
  }

  // The display counter: each increase between two readings, whatever the gap (it keeps counting while it
  // is not read). It falls back to zero shortly after midnight: a lower value is a reset, and the increase
  // is the new value itself, energy of the new day, so it goes to the hour of the later reading.
  const counted = display.filter((r) => closeAt === undefined || r.ts <= closeAt);
  for (let k = 0; k < counted.length; k++) {
    const a = counted[k]!;
    if (inside(a.ts)) chunk(a.ts).yieldN++;
    const b = counted[k + 1];
    if (!b) continue;
    const reset = b.kwh < a.kwh;
    const at = reset ? b.ts : a.ts;
    if (inside(at)) chunk(at).yieldKwh += reset ? b.kwh : b.kwh - a.kwh;
  }
  return out;
}

/** Complete cycles that start in the span: their durations (the count of all cycles is in the totals). */
export interface CycleDurations {
  complete: number;
  totalSec: number;
  minSec: number | null;
  /** Complete cycles shorter than the short-cycle anomaly threshold (15 minutes). */
  short: number;
}

export function cycleDurations(rows: Series, from: UnixSeconds, end: UnixSeconds): CycleDurations {
  const v = (k: PeriodColumn, i: number) => rows.values[k]?.[i] ?? null;
  const durations = detectCycles(
    rows.ts.map((ts, i) => ({ ts, on: compressorOn({ compressorModulation: v('compressorModulation', i), electricPower: v('electricPower', i) }) })),
    MAX_GAP_SEC,
  ).flatMap((c) => (c.complete && c.end !== undefined && c.start >= from && c.start < end ? [c.end - c.start] : []));
  return {
    complete: durations.length,
    totalSec: durations.reduce((a, b) => a + b, 0),
    minSec: durations.length > 0 ? Math.min(...durations) : null,
    short: durations.filter((d) => d < DEFAULT_THRESHOLDS.shortCycleSec).length,
  };
}

export interface PeriodParts {
  from: UnixSeconds;
  to: UnixSeconds;
  now: UnixSeconds;
  /** Totals of the hours (and partial hours) of the span, in time order. */
  chunks: readonly HourChunk[];
  /** Local midnights inside the span: the days on which the yield source is chosen. */
  midnights: readonly UnixSeconds[];
  durations: CycleDurations;
  /** Open-Meteo hourly temperatures in the span. */
  weather: readonly { ts: UnixSeconds; temp: number }[];
  /** The whole local days inside the span, with their counter day when a report holds it. */
  wholeDays: readonly { date: string; counter: CounterDay | null }[];
  /** Recent daily reports, newest first: the energy model. */
  reports: readonly DailyReport[];
}

export interface PeriodSummary {
  from: UnixSeconds;
  to: UnixSeconds;
  /** End of the figures: `to`, or now when the span reaches into the future (a preset ends a minute from now). */
  end: UnixSeconds;
  hours: number;
  /** Share of the span covered by power readings (0–1). */
  coverage: number;
  counter: {
    /** Σ of the counter steps; `null` when no whole day has one. */
    kwh: number | null;
    /** Whole local days inside the span. */
    days: number;
    /** Of those, the ones with a counter step. */
    withValue: number;
    /** Days with a power cut: the system was off for part of them. */
    powerCuts: number;
    first: string | null;
    last: string | null;
  };
  yieldKwh: number | null;
  /** `display`: the heat pump's daily yield; `power`: the `thermalPower` integral; `mixed`: some days each. */
  yieldSource: 'display' | 'power' | 'mixed' | null;
  compressorKwh: number | null;
  /** Estimate of the electric energy of the span (compressor + what the integral misses). */
  electricKwh: number | null;
  model: EnergyModel | null;
  cop: number | null;
  runningSec: number | null;
  /** Share of the observed time with the compressor running (0–1). */
  runningShare: number | null;
  cycles: { count: number; completeCount: number; avgSec: number | null; minSec: number | null; short: number };
  meanFlowRunning: number | null;
  meanOutdoor: number | null;
  meanOutdoorSource: 'weather' | 'sensor' | null;
  degreeDays: number | null;
}

export function summarize(parts: PeriodParts): PeriodSummary {
  const { from, to } = parts;
  const end = Math.max(from, Math.min(to, parts.now));
  const elapsed = end - from;
  const hours = elapsed / 3600;
  const chunks = [...parts.chunks].sort((a, b) => a.hour - b.hour);
  const sum = emptyTotals();
  for (const c of chunks) for (const k of TOTALS_KEYS) sum[k] += c[k];

  // --- electric -----------------------------------------------------------------------
  const coverage = elapsed > 0 ? Math.min(1, sum.powerSec / elapsed) : 0;
  const compressorKwh = sum.powerSec > 0 ? sum.compressorKwh : null;
  const model = energyModel(parts.reports);
  const electricKwh = model !== null && compressorKwh !== null && coverage >= MIN_COVERAGE ? estimateElectricKwh(model, compressorKwh, hours) : null;

  const withCounter = parts.wholeDays.filter((d) => d.counter?.kwh !== null && d.counter?.kwh !== undefined);
  const counter = {
    kwh: withCounter.length > 0 ? withCounter.reduce((s, d) => s + d.counter!.kwh!, 0) : null,
    days: parts.wholeDays.length,
    withValue: withCounter.length,
    powerCuts: parts.wholeDays.filter((d) => d.counter?.powerCut).length,
    first: parts.wholeDays[0]?.date ?? null,
    last: parts.wholeDays.at(-1)?.date ?? null,
  };

  // --- yield: per local day, the display counter when it was read that day, the thermal power otherwise ---
  // Per day, not per hour: an increase between two readings covers the hours in between, which would
  // otherwise be counted twice.
  const days: { display: number; thermal: number; readings: number; thermalSec: number }[] = [];
  let day = -1;
  let m = 0;
  for (const c of chunks) {
    while (m < parts.midnights.length && parts.midnights[m]! <= c.hour) m++;
    if (m !== day) {
      days.push({ display: 0, thermal: 0, readings: 0, thermalSec: 0 });
      day = m;
    }
    const d = days.at(-1)!;
    d.display += c.yieldKwh;
    d.readings += c.yieldN;
    d.thermal += c.thermalKwh;
    d.thermalSec += c.thermalSec;
  }
  let yieldKwh = 0;
  let displayDays = 0;
  let powerDays = 0;
  for (const d of days) {
    if (d.readings > 0) {
      yieldKwh += d.display;
      displayDays++;
    } else if (d.thermalSec > 0) {
      yieldKwh += d.thermal;
      powerDays++;
    }
  }
  const yieldSource = displayDays > 0 && powerDays > 0 ? 'mixed' : displayDays > 0 ? 'display' : powerDays > 0 ? 'power' : null;
  const yieldValue = yieldSource === null ? null : yieldKwh;

  // --- weather ------------------------------------------------------------------------
  const temps = parts.weather.filter((w) => w.ts >= from && w.ts < end).map((w) => w.temp);
  const meanWeather = temps.length > 0 && temps.length >= MIN_WEATHER_SHARE * hours ? temps.reduce((a, b) => a + b, 0) / temps.length : null;
  const meanSensor = sum.outdoorN > 0 ? sum.outdoorSum / sum.outdoorN : null;
  const meanOutdoor = meanWeather ?? meanSensor;

  const d = parts.durations;
  return {
    from,
    to,
    end,
    hours,
    coverage,
    counter,
    yieldKwh: yieldValue,
    yieldSource,
    compressorKwh,
    electricKwh,
    model,
    cop: yieldValue !== null && electricKwh !== null ? cop(yieldValue, electricKwh) : null,
    runningSec: sum.observedSec > 0 ? sum.runningSec : null,
    runningShare: sum.observedSec > 0 ? sum.runningSec / sum.observedSec : null,
    cycles: { count: sum.cycleStarts, completeCount: d.complete, avgSec: d.complete > 0 ? d.totalSec / d.complete : null, minSec: d.minSec, short: d.short },
    meanFlowRunning: sum.flowRunningN > 0 ? sum.flowRunningSum / sum.flowRunningN : null,
    meanOutdoor,
    meanOutdoorSource: meanWeather !== null ? 'weather' : meanSensor !== null ? 'sensor' : null,
    // The brief's degree-days, (20 − mean) per day, over the span's length.
    degreeDays: meanOutdoor === null ? null : degreeDays(meanOutdoor) * (elapsed / 86_400),
  };
}

/** Whole local days inside [from, end): each day's 00–24 window lies entirely in the span. */
export function wholeDaysIn(from: UnixSeconds, end: UnixSeconds, timeZone: string = HOME_TIME_ZONE): string[] {
  const days: string[] = [];
  if (end <= from) return days;
  const last = localDate(end, timeZone);
  for (let date = localDate(from, timeZone); date <= last; date = nextDate(date)) {
    // reportWindow(D, 0) is the calendar day before D, 00–24.
    const window = reportWindow(nextDate(date), timeZone, 0);
    if (window.start >= from && window.end <= end) days.push(date);
  }
  return days;
}

// --- database ------------------------------------------------------------------------------

type Pending = readonly { ts: UnixSeconds; values: Record<string, number | null> }[];

const TOTALS_COLUMNS = TOTALS_KEYS.join(', ');

/** Creates `hour_totals`, or rebuilds it empty when `HOUR_TOTALS_VERSION` changed (the hourly job refills it). */
export function ensureHourTotals(db: Db): void {
  const stored = db.prepare(`SELECT value FROM meta WHERE key = 'hour_totals_version'`).get() as { value: string } | undefined;
  if (stored?.value === String(HOUR_TOTALS_VERSION)) return;
  transaction(db, () => {
    db.exec('DROP TABLE IF EXISTS hour_totals');
    db.exec(`CREATE TABLE hour_totals (hour INTEGER PRIMARY KEY, ${TOTALS_KEYS.map((k) => `${k} REAL NOT NULL`).join(', ')}) WITHOUT ROWID`);
    db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('hour_totals_version', ?)`).run(String(HOUR_TOTALS_VERSION));
  });
}

function columnsOf(db: Db, table: 'process' | 'counters'): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
}

/** Process rows in [from, to), with the ones still in memory (`pending`, not yet flushed). */
function loadRows(db: Db, pending: Pending, cols: readonly PeriodColumn[], from: UnixSeconds, to: UnixSeconds): Series {
  const rows = seriesRaw(db, 'process', cols, from, to);
  const lastStored = rows.ts.at(-1) ?? -Infinity;
  for (const row of [...pending].sort((a, b) => a.ts - b.ts)) {
    if (row.ts < from || row.ts >= to || row.ts <= lastStored) continue;
    rows.ts.push(row.ts);
    for (const c of cols) rows.values[c]!.push(row.values[c] ?? null);
  }
  return rows;
}

/** Readings of the processes and of the display yield over [from, to). */
function load(db: Db, pending: Pending, from: UnixSeconds, to: UnixSeconds, timeZone: string): { rows: Series; display: YieldReading[] } {
  const available = columnsOf(db, 'process');
  const rows = loadRows(
    db,
    pending,
    PERIOD_COLUMNS.filter((c) => available.has(c)),
    from,
    to,
  );
  const minute = rows.ts.flatMap((ts, i) => {
    const kwh = rows.values['yieldToday']?.[i];
    return kwh === null || kwh === undefined ? [] : [{ ts, kwh }];
  });
  const quarter = columnsOf(db, 'counters').has('thermalYieldToday')
    ? (db.prepare('SELECT ts, thermalYieldToday AS kwh FROM counters WHERE ts >= ? AND ts < ? AND thermalYieldToday IS NOT NULL ORDER BY ts').all(from, to) as unknown as YieldReading[])
    : [];
  return { rows, display: displayYield(minute, quarter, localMidnights(from - 86_400, to, timeZone)) };
}

/** Hour totals of [from, to) from the readings, one day at a time (bounded memory on the Pi). */
function totalsFromReadings(db: Db, pending: Pending, from: UnixSeconds, to: UnixSeconds, timeZone: string, closeAt?: UnixSeconds): HourChunk[] {
  const chunks: HourChunk[] = [];
  for (let start = from; start < to; start += 86_400) {
    const stop = Math.min(start + 86_400, to);
    const until = closeAt === undefined ? stop + LOOKAHEAD_SEC : Math.min(stop + LOOKAHEAD_SEC, closeAt);
    const { rows, display } = load(db, pending, start - LOOKBACK_SEC, until, timeZone);
    chunks.push(...hourTotals(rows, start, stop, closeAt, display).values());
  }
  return chunks;
}

/** Durations of the complete cycles stored by the analysis job (`cycle` events, every 15 minutes). */
function storedCycleDurations(db: Db, from: UnixSeconds, end: UnixSeconds): CycleDurations {
  const r = db
    .prepare(
      `SELECT count(*) AS n, coalesce(sum(ts_end - ts), 0) AS total, min(ts_end - ts) AS shortest, coalesce(sum(ts_end - ts < ?), 0) AS short
       FROM events WHERE kind = 'cycle' AND ts >= ? AND ts < ? AND ts_end IS NOT NULL`,
    )
    .get(DEFAULT_THRESHOLDS.shortCycleSec, from, end) as { n: number; total: number; shortest: number | null; short: number };
  return { complete: r.n, totalSec: r.total, minSec: r.shortest, short: r.short };
}

function storedHours(db: Db, from: UnixSeconds, to: UnixSeconds): HourChunk[] {
  return db.prepare(`SELECT hour, ${TOTALS_COLUMNS} FROM hour_totals WHERE hour >= ? AND hour < ? ORDER BY hour`).all(from, to) as unknown as HourChunk[];
}

/**
 * The totals of [from, to) from the database. `now`: the current time (synchronised clock).
 * `pending`: the process rows still in memory. `rawMaxSec`: up to this span, the minute readings only.
 */
export function buildPeriodSummary(
  db: Db,
  pending: Pending,
  from: UnixSeconds,
  to: UnixSeconds,
  now: UnixSeconds,
  timeZone: string = HOME_TIME_ZONE,
  rawMaxSec: number = RAW_SUMMARY_MAX_SEC,
): PeriodSummary {
  const end = Math.max(from, Math.min(to, now));
  let chunks: HourChunk[];
  let durations: CycleDurations;
  if (end - from <= rawMaxSec) {
    const { rows, display } = load(db, pending, from - LOOKBACK_SEC, end, timeZone);
    chunks = [...hourTotals(rows, from, end, end, display).values()];
    durations = cycleDurations(rows, from, end);
  } else {
    // Partial first hour and the hours not aggregated yet (the current one) from the readings, the rest stored.
    ensureHourTotals(db);
    const firstHour = Math.ceil(from / 3600) * 3600;
    const lastStored = (db.prepare('SELECT max(hour) AS h FROM hour_totals').get() as { h: number | null }).h;
    const storedEnd = lastStored === null ? firstHour : Math.max(firstHour, Math.min(Math.floor(end / 3600) * 3600, lastStored + 3600));
    chunks = [
      ...totalsFromReadings(db, pending, from, firstHour, timeZone),
      ...storedHours(db, firstHour, storedEnd),
      ...totalsFromReadings(db, pending, storedEnd, end, timeZone, end),
    ];
    durations = storedCycleDurations(db, from, end);
  }

  const weather = db.prepare('SELECT ts, temp FROM weather WHERE ts >= ? AND ts < ? ORDER BY ts').all(from, end) as { ts: number; temp: number }[];

  // The counter of day D is in the report published on D + 1.
  const days = wholeDaysIn(from, end, timeZone);
  const counters = new Map<string, CounterDay>();
  if (days.length > 0) {
    const reports = db.prepare('SELECT data FROM daily_reports WHERE date > ? AND date <= ?').all(days[0]!, nextDate(days.at(-1)!)) as { data: string }[];
    for (const r of reports) {
      const c = (JSON.parse(r.data) as DailyReport).counterDay;
      if (c) counters.set(c.date, c);
    }
  }
  const recent = (db.prepare('SELECT data FROM daily_reports ORDER BY date DESC LIMIT ?').all(FORECAST_HISTORY_DAYS + 1) as { data: string }[]).map(
    (r) => JSON.parse(r.data) as DailyReport,
  );

  return summarize({
    from,
    to,
    now,
    chunks,
    midnights: localMidnights(from, end, timeZone).filter((m) => m < end),
    durations,
    weather: weather.map((w) => ({ ts: w.ts, temp: w.temp })),
    wholeDays: days.map((date) => ({ date, counter: counters.get(date) ?? null })),
    reports: recent,
  });
}

/**
 * Stores the totals of the complete hours not stored yet, one day at a time; the last stored hour is
 * recomputed, for the readings flushed after it ended. After a change of `HOUR_TOTALS_VERSION` all of them
 * are recomputed from the readings still kept. Idempotent.
 */
export function runHourTotals(db: Db, now: UnixSeconds, timeZone: string = HOME_TIME_ZONE): number {
  ensureHourTotals(db);
  const currentHour = Math.floor(now / 3600) * 3600;
  const last = (db.prepare('SELECT max(hour) AS h FROM hour_totals').get() as { h: number | null }).h;
  const first = (db.prepare('SELECT min(ts) AS ts FROM process').get() as { ts: number | null }).ts;
  const from = last ?? (first === null ? null : Math.floor(first / 3600) * 3600);
  if (from === null || from >= currentHour) return 0;

  const insert = db.prepare(`INSERT OR REPLACE INTO hour_totals (hour, ${TOTALS_COLUMNS}) VALUES (?${', ?'.repeat(TOTALS_KEYS.length)})`);
  let written = 0;
  for (let start = from; start < currentHour; start += 86_400) {
    const stop = Math.min(start + 86_400, currentHour);
    const { rows, display } = load(db, [], start - LOOKBACK_SEC, stop + LOOKAHEAD_SEC, timeZone);
    const hours = hourTotals(rows, start, stop, undefined, display);
    transaction(db, () => {
      for (const [hour, t] of hours) {
        insert.run(hour, ...TOTALS_KEYS.map((k) => t[k]));
        written++;
      }
    });
  }
  return written;
}
