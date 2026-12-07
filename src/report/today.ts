/**
 * The "Oggi" tile of the dashboard: energy from local midnight to now.
 *
 * - Thermal: the heat pump's own daily yield, the number on its module display (`yieldToday`, or the
 *   15-minute `thermalYieldToday` counter when missing). Not the power integral, which ran ~4% lower on 15 Nov 2026.
 * - Electric: no counter moves during the day (the 700 adds the day after midnight, the heat pump's totals
 *   showed no change for hours on 16 Nov 2026), so it is an estimate: the compressor-only integral since
 *   midnight plus what that integral misses (standby, compressor heating, pumps: it reads 0 with the
 *   compressor off). The missing part is learnt from the controller counter of the last days, as a fixed
 *   power plus a share of the compressor's energy (`energyModel`). With few days it is all taken as fixed,
 *   so the estimate keeps growing while the compressor is off. The next morning the day's counter step
 *   replaces it in the days table.
 */
import { integrateKwh, type PowerSample } from '../analytics/energy.ts';
import { HOME_TIME_ZONE, localDate, localToUtc } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import type { Db } from '../store/db.ts';
import { seriesRaw } from '../store/queries.ts';
import { MAX_GAP_SEC, MIN_COVERAGE, type DailyReport } from './daily.ts';
import { FORECAST_HISTORY_DAYS } from './forecast.ts';

/**
 * Days needed to split the missing energy into a fixed part and a part proportional to the compressor's.
 * With the counter's 1 kWh resolution, fewer days give a fit dominated by rounding.
 */
export const MIN_FIT_DAYS = 5;

/** What the compressor-only integral misses, per day: `fixedKw` × hours + `perCompressorKwh` × compressor kWh. */
export interface EnergyModel {
  /** Power drawn all the time and invisible to the integral (kW). */
  fixedKw: number;
  /** Extra kWh per kWh of compressor-only energy. */
  perCompressorKwh: number;
  days: number;
  /** `fixed`: too few days to split, the whole difference is taken as fixed. `fitted`: least squares on both terms. */
  kind: 'fixed' | 'fitted';
}

/**
 * Learns the missing energy from the last days (reports newest first): for each day, counter step minus
 * compressor-only integral, against the day's hours and compressor energy. Both terms are kept ≥ 0.
 */
export function energyModel(reports: readonly DailyReport[]): EnergyModel | null {
  const days = reports
    .map((r) => r.counterDay)
    .filter((c) => c && c.kwh !== null && !c.powerCut && c.compressorKwh !== null)
    .slice(0, FORECAST_HISTORY_DAYS)
    .map((c) => ({ missing: c!.kwh! - c!.compressorKwh!, compressor: c!.compressorKwh!, hours: (c!.window.end - c!.window.start) / 3600 }));
  if (days.length === 0) return null;

  const sum = (f: (d: (typeof days)[number]) => number) => days.reduce((s, d) => s + f(d), 0);
  const allFixed = (kind: EnergyModel['kind']): EnergyModel => ({
    fixedKw: Math.max(0, sum((d) => d.missing * d.hours) / sum((d) => d.hours * d.hours)),
    perCompressorKwh: 0,
    days: days.length,
    kind,
  });
  if (days.length < MIN_FIT_DAYS) return allFixed('fixed');

  // Least squares of missing = fixedKw × hours + perCompressorKwh × compressor.
  const aa = sum((d) => d.compressor * d.compressor);
  const ah = sum((d) => d.compressor * d.hours);
  const hh = sum((d) => d.hours * d.hours);
  const ma = sum((d) => d.missing * d.compressor);
  const mh = sum((d) => d.missing * d.hours);
  const det = aa * hh - ah * ah;
  // Days with the same compressor energy cannot tell the two terms apart.
  if (det <= 1e-9 * aa * hh) return allFixed('fitted');
  const perCompressorKwh = (ma * hh - mh * ah) / det;
  const fixedKw = (mh * aa - ma * ah) / det;
  if (perCompressorKwh < 0) return allFixed('fitted');
  if (fixedKw < 0) return { fixedKw: 0, perCompressorKwh: Math.max(0, ma / aa), days: days.length, kind: 'fitted' };
  return { fixedKw, perCompressorKwh, days: days.length, kind: 'fitted' };
}

/**
 * Electric energy the controller counter would show: the compressor-only integral plus what it misses,
 * over `hours`. Shared by the "Oggi" tile and the period totals.
 */
export function estimateElectricKwh(model: EnergyModel, compressorKwh: number, hours: number): number {
  return compressorKwh * (1 + model.perCompressorKwh) + model.fixedKw * hours;
}

export interface TodayInput {
  date: string;
  /** Local midnight. */
  since: UnixSeconds;
  now: UnixSeconds;
  /** Electric power readings since midnight, sorted. */
  power: readonly PowerSample[];
  /** Readings of the day's yield since midnight, sorted. */
  yieldReadings: readonly { ts: UnixSeconds; kwh: number | null }[];
  /** Stored daily reports, newest first. */
  reports: readonly DailyReport[];
}

export interface Today {
  date: string;
  since: UnixSeconds;
  now: UnixSeconds;
  /** Hours since midnight. */
  hours: number;
  /** Share of the time since midnight covered by power readings (0–1). */
  coverage: number;
  /** Compressor-only integral since midnight. */
  compressorKwh: number | null;
  /** Estimate of what the controller counter will add for today so far; `null` without a model or with a gap. */
  electricKwh: number | null;
  model: EnergyModel | null;
  /** The heat pump's daily yield, as on its display. */
  yieldKwh: number | null;
  yieldTs: UnixSeconds | null;
  /** This morning's forecast for the whole day (controller counter). */
  forecastKwh: number | null;
}

export function computeToday(input: TodayInput): Today {
  const { since, now } = input;
  const power = input.power.filter((p) => p.ts >= since && p.ts <= now);
  // The last reading holds until now (left-rectangle rule, as in the reports).
  const last = power.at(-1);
  const samples = last && now - last.ts <= MAX_GAP_SEC ? [...power, { ts: now, kw: null }] : power;
  const integral = integrateKwh(samples, MAX_GAP_SEC);
  const elapsed = now - since;
  const hours = elapsed / 3600;
  const coverage = elapsed > 0 ? Math.min(1, integral.coveredSec / elapsed) : 0;
  const compressorKwh = power.some((p) => p.kw !== null) ? integral.kwh : null;

  const model = energyModel(input.reports);
  const electricKwh = model !== null && compressorKwh !== null && coverage >= MIN_COVERAGE ? estimateElectricKwh(model, compressorKwh, hours) : null;

  const yieldReading = input.yieldReadings.filter((y) => y.ts >= since && y.kwh !== null).at(-1);
  const forecast = input.reports.find((r) => r.forecast?.window.start === since)?.forecast ?? null;

  return {
    date: input.date,
    since,
    now,
    hours,
    coverage,
    compressorKwh,
    electricKwh,
    model,
    yieldKwh: yieldReading?.kwh ?? null,
    yieldTs: yieldReading?.ts ?? null,
    forecastKwh: forecast?.kwh ?? null,
  };
}

function columnsOf(db: Db, table: 'process' | 'counters'): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
}

/**
 * Today's tile from the database, plus the process rows still in memory (`pending`, not yet flushed).
 * `now`: the current time (synchronised clock).
 */
export function buildToday(
  db: Db,
  pending: readonly { ts: UnixSeconds; values: Record<string, number | null> }[],
  now: UnixSeconds,
  timeZone: string = HOME_TIME_ZONE,
): Today {
  const date = localDate(now, timeZone);
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const since = localToUtc(year, month, day, 0, timeZone);

  const processCols = ['electricPower', 'yieldToday'].filter((c) => columnsOf(db, 'process').has(c));
  const rows = seriesRaw(db, 'process', processCols, since, now + 1);
  const lastStored = rows.ts.at(-1) ?? -Infinity;
  const extra = pending.filter((r) => r.ts >= since && r.ts <= now && r.ts > lastStored).sort((a, b) => a.ts - b.ts);
  const ts = [...rows.ts, ...extra.map((r) => r.ts)];
  const column = (key: string) => [...(rows.values[key] ?? rows.ts.map(() => null)), ...extra.map((r) => r.values[key] ?? null)];
  const power = column('electricPower');
  const processYield = column('yieldToday');

  const counterYield = columnsOf(db, 'counters').has('thermalYieldToday')
    ? seriesRaw(db, 'counters', ['thermalYieldToday'], since, now + 1)
    : { ts: [], values: { thermalYieldToday: [] } };
  const yieldReadings = [
    ...counterYield.ts.map((t, i) => ({ ts: t, kwh: counterYield.values['thermalYieldToday']![i] ?? null })),
    ...ts.map((t, i) => ({ ts: t, kwh: processYield[i] ?? null })),
  ].sort((a, b) => a.ts - b.ts);

  const reports = (db.prepare('SELECT data FROM daily_reports ORDER BY date DESC LIMIT ?').all(FORECAST_HISTORY_DAYS + 1) as { data: string }[]).map(
    (r) => JSON.parse(r.data) as DailyReport,
  );

  return computeToday({ date, since, now, power: ts.map((t, i) => ({ ts: t, kw: power[i] ?? null })), yieldReadings, reports });
}
