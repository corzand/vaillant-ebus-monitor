import { detectCycles, summarizeCycles, type CycleSummary } from '../analytics/cycles.ts';
import { degreeDays, kwhPerDegreeDay, mean } from '../analytics/degree-days.ts';
import { cop, cumulativeIncrease, integrateKwh } from '../analytics/energy.ts';
import { compressorOn, type AnalysisColumn } from '../analytics/process-row.ts';
import type { Interval, UnixSeconds } from '../analytics/types.ts';
import type { Forecast, ForecastCheck } from './forecast.ts';

/** Old setup, 1–8 November 2026: ~33 kWh electric over 77.5 degree-days (Open-Meteo, mean 10.3 °C). */
export const OLD_SETUP = { kwhPerDay: 33 / 8, kwhPerDegreeDay: 33 / 77.5 } as const;

/** Maximum interval between two readings still integrated (3 polls). */
export const MAX_GAP_SEC = 180;
/**
 * Coverage below which the day is incomplete. The controller counter cannot fill the gap: it steps
 * once a day, after midnight, with the previous calendar day's consumption.
 */
export const MIN_COVERAGE = 0.9;
/** Hourly weather values needed to trust the Open-Meteo daily mean. */
const MIN_WEATHER_HOURS = 20;
/**
 * The controller adds the previous day's consumption a few minutes after midnight (00:03–00:11 seen on
 * 15 Nov 2026): a reading at least this long after midnight already includes the step.
 */
const COUNTER_SETTLE_SEC = 30 * 60;

/**
 * The calendar day whose consumption the controller counter added at the midnight inside the report window.
 * This is the reference measure for kWh per degree-day and for the comparison with the old setup, which was
 * measured with the same counter (investigation of 16 Nov 2026, NOTES.md "Due misure dell'energia elettrica").
 */
export interface CounterDay {
  /** Local calendar day (YYYY-MM-DD), the day before the report date. */
  date: string;
  window: Interval;
  /** Step of the controller counter: 1 kWh resolution, so ±1 kWh. `null` without readings on both sides of midnight. */
  kwh: number | null;
  /**
   * The controller lost power during the day (monthly counter at 0, back to the month's total after midnight, as on 14 Nov 2026):
   * the system was off for part of the day, so the day has no kWh per degree-day and stays out of the ratios.
   */
  powerCut: boolean;
  /** Open-Meteo mean of the calendar day. */
  meanOutdoor: number | null;
  degreeDays: number | null;
  kwhPerDegreeDay: number | null;
  /**
   * Integral of the heat pump's instantaneous power on the same day (≥ 90 % coverage). It reads 0 with the
   * compressor off, in steps of 0.1 kW: it leaves out standby and everything below 50 W.
   */
  compressorKwh: number | null;
  /** `thermalPower` integral: whether the heat pump's "yield" is the heat delivered or the energy taken from the air is still open. */
  thermalKwh: number | null;
}

export interface DailyReport {
  date: string;
  window: Interval;
  /** Share of the window covered by readings (0–1). */
  coverage: number;
  /** Readings cover less than MIN_COVERAGE of the window: no kWh per degree-day from the power integral. */
  partial: boolean;
  meanOutdoor: number | null;
  meanOutdoorSource: 'weather' | 'sensor' | null;
  meanOutdoorSensor: number | null;
  meanOutdoorWeather: number | null;
  degreeDays: number | null;
  /**
   * Integral of the electric power readings over the window. Only what the compressor draws, as the heat
   * pump reports it (0 when stopped, 0.1 kW steps): lower than the controller counter. See `counterDay`.
   */
  electricKwh: number | null;
  /**
   * Increase of the controller's energy counter (1 kWh resolution), shown next to the integral. The
   * controller updates it once a day just after midnight, so an 08–08 window holds one step: the
   * consumption of the previous calendar day.
   */
  electricKwhCounter: number | null;
  thermalKwh: number | null;
  cop: number | null;
  /** From the power integral (`electricKwh`): compressor only. The reference figure is `counterDay.kwhPerDegreeDay`. */
  kwhPerDegreeDay: number | null;
  /** Missing in reports stored before 17 Nov 2026. */
  counterDay?: CounterDay | null;
  /** Σ kWh ÷ Σ degree-days of the controller counter over the last days (set by buildDailyReport). */
  counterRecent?: CounterRatio | null;
  compressorHours: number | null;
  compressorStarts: number | null;
  cycles: CycleSummary;
  meanFlowRunning: number | null;
  anomalies: Record<string, number>;
  comparison: { previousKwhPerDegreeDay: number | null; oldSetupKwhPerDegreeDay: number };
  /** Electric energy expected in the next report window (set by buildDailyReport). */
  forecast: Forecast | null;
  /** The previous report's forecast against this window's energy (set by buildDailyReport). */
  forecastCheck: ForecastCheck | null;
}

export interface CounterRatio {
  kwh: number;
  degreeDays: number;
  kwhPerDegreeDay: number;
  days: number;
}

export interface DailyInput {
  date: string;
  window: Interval;
  /** The local calendar day before `date`, 00–24: the day of the counter step (see CounterDay). */
  counterDay: { date: string; window: Interval };
  /** Process rows from some hours before the window (cycle edges) and from the start of `counterDay`, to the end of the window. */
  process: { ts: UnixSeconds[]; values: Partial<Record<AnalysisColumn, (number | null)[]>> };
  /** Counter rows from just before the window start to its end. */
  counters: { ts: UnixSeconds[]; values: Record<string, (number | null)[]> };
  /** Hourly outdoor temperature from Open-Meteo within the window and within `counterDay`. */
  weather: { ts: UnixSeconds; temp: number }[];
  /** Anomaly events that started within the window, by kind. */
  anomalies: Record<string, number>;
  previous: DailyReport | null;
}

export function computeDailyReport(input: DailyInput): DailyReport {
  const { window } = input;
  const inWindow = (ts: UnixSeconds) => ts >= window.start && ts < window.end;
  const p = input.process;
  const col = (k: AnalysisColumn, i: number) => p.values[k]?.[i] ?? null;
  const idx = p.ts.map((_, i) => i).filter((i) => inWindow(p.ts[i]!));

  const electric = integrateKwh(idx.map((i) => ({ ts: p.ts[i]!, kw: col('electricPower', i) })), MAX_GAP_SEC);
  const thermal = integrateKwh(idx.map((i) => ({ ts: p.ts[i]!, kw: col('thermalPower', i) })), MAX_GAP_SEC);
  const windowSec = window.end - window.start;
  const readings = idx.filter((i) => col('flowTemp', i) !== null || col('electricPower', i) !== null).length;
  const coverage = Math.min(1, (readings * 60) / windowSec);

  const onAt = (i: number) =>
    compressorOn({ compressorModulation: col('compressorModulation', i), electricPower: col('electricPower', i) });
  const cycles = detectCycles(p.ts.map((ts, i) => ({ ts, on: onAt(i) })), MAX_GAP_SEC).filter((c) => inWindow(c.start));

  const meanOutdoorSensor = mean(idx.map((i) => col('outdoorTemp', i)));
  const weatherTemps = input.weather.filter((w) => inWindow(w.ts)).map((w) => w.temp);
  const meanOutdoorWeather = weatherTemps.length >= MIN_WEATHER_HOURS ? mean(weatherTemps) : null;
  const meanOutdoor = meanOutdoorWeather ?? meanOutdoorSensor;
  const dd = meanOutdoor === null ? null : degreeDays(meanOutdoor);

  const counterIncrease = (key: string) => {
    const values = input.counters.values[key];
    return values && values.some((v) => v !== null) ? cumulativeIncrease(values) : null;
  };
  // The running total first: after a power cut the monthly counter reads 0 until the next midnight update.
  const electricKwhCounter = counterIncrease('electricEnergyTotal') ?? counterIncrease('electricEnergyMonth');
  const partial = electric.coveredSec < MIN_COVERAGE * windowSec;
  const counterDay = computeCounterDay(input, electricKwhCounter);
  const electricForRatio = partial ? null : electric.kwh;

  return {
    date: input.date,
    window,
    coverage,
    partial,
    meanOutdoor,
    meanOutdoorSource: meanOutdoorWeather !== null ? 'weather' : meanOutdoorSensor !== null ? 'sensor' : null,
    meanOutdoorSensor,
    meanOutdoorWeather,
    degreeDays: dd,
    electricKwh: electric.coveredSec > 0 ? electric.kwh : null,
    electricKwhCounter,
    thermalKwh: thermal.coveredSec > 0 ? thermal.kwh : null,
    cop: electric.coveredSec > 0 && thermal.coveredSec > 0 ? cop(thermal.kwh, electric.kwh) : null,
    kwhPerDegreeDay: electricForRatio === null || meanOutdoor === null ? null : kwhPerDegreeDay(electricForRatio, meanOutdoor),
    compressorHours: counterIncrease('compressorHours'),
    compressorStarts: counterIncrease('compressorStarts'),
    cycles: summarizeCycles(cycles),
    meanFlowRunning: mean(idx.filter((i) => onAt(i) === true).map((i) => col('flowTemp', i))),
    anomalies: input.anomalies,
    counterDay,
    counterRecent: null,
    comparison: { previousKwhPerDegreeDay: input.previous?.kwhPerDegreeDay ?? null, oldSetupKwhPerDegreeDay: OLD_SETUP.kwhPerDegreeDay },
    forecast: null,
    forecastCheck: null,
  };
}

/** Readings of the energy counter the report uses: the running total, or the monthly one when the total is missing. */
function counterReadings(input: DailyInput): { ts: UnixSeconds; v: number }[] {
  for (const key of ['electricEnergyTotal', 'electricEnergyMonth']) {
    const values = input.counters.values[key];
    if (!values || !values.some((v) => v !== null)) continue;
    return input.counters.ts.flatMap((ts, i) => (values[i] === null || values[i] === undefined ? [] : [{ ts, v: values[i]! }]));
  }
  return [];
}

function computeCounterDay(input: DailyInput, step: number | null): CounterDay {
  const { date, window } = input.counterDay;
  const inDay = (ts: UnixSeconds) => ts >= window.start && ts < window.end;
  const readings = counterReadings(input);
  // The step is the whole day only with one reading before midnight and one after the update.
  const bracketed = readings.some((r) => r.ts < window.end) && readings.some((r) => r.ts >= window.end + COUNTER_SETTLE_SEC);
  const kwh = bracketed ? step : null;
  // After a power cut the monthly counter reads 0 until midnight, then comes back to the month's total
  // (0 → 58 with a 1 kWh step on 14–15 Nov 2026). A month at 0 that grows only by the day's step is a
  // quiet month (summer, or the 1st), not a cut.
  const month = input.counters.values['electricEnergyMonth'] ?? [];
  const monthAfter = input.counters.ts.flatMap((ts, i) => (ts >= window.end + COUNTER_SETTLE_SEC && month[i] != null ? [month[i]!] : [])).at(-1);
  const powerCut =
    input.counters.ts.some((ts, i) => inDay(ts) && month[i] === 0) && monthAfter !== undefined && monthAfter > (step ?? 0) + 1;

  const temps = input.weather.filter((w) => inDay(w.ts)).map((w) => w.temp);
  const meanOutdoor = temps.length >= MIN_WEATHER_HOURS ? mean(temps) : null;

  const p = input.process;
  const idx = p.ts.map((_, i) => i).filter((i) => inDay(p.ts[i]!));
  const series = (k: AnalysisColumn) => idx.map((i) => ({ ts: p.ts[i]!, kw: p.values[k]?.[i] ?? null }));
  const complete = (x: { coveredSec: number }) => x.coveredSec >= MIN_COVERAGE * (window.end - window.start);
  const compressor = integrateKwh(series('electricPower'), MAX_GAP_SEC);
  const thermal = integrateKwh(series('thermalPower'), MAX_GAP_SEC);

  return {
    date,
    window,
    kwh,
    powerCut,
    meanOutdoor,
    degreeDays: meanOutdoor === null ? null : degreeDays(meanOutdoor),
    kwhPerDegreeDay: kwh === null || meanOutdoor === null || powerCut ? null : kwhPerDegreeDay(kwh, meanOutdoor),
    compressorKwh: complete(compressor) ? compressor.kwh : null,
    thermalKwh: complete(thermal) ? thermal.kwh : null,
  };
}
