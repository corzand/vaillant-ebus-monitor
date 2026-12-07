import { degreeDays, mean } from '../analytics/degree-days.ts';
import type { Interval } from '../analytics/types.ts';
import type { CounterRatio, DailyReport } from './daily.ts';

/** Days of history used for the coefficient, and the minimum needed to forecast at all. */
export const FORECAST_HISTORY_DAYS = 7;
export const FORECAST_MIN_DAYS = 3;
/** Forecast hours needed in the window to trust its mean. */
const MIN_FORECAST_HOURS = 20;
/** Days milder than this carry little signal (sun, internal gains) and are left out of the coefficient. */
const MIN_DEGREE_DAYS = 2;

export interface Forecast {
  /** A local calendar day, 00–24: the day the controller counter will report in the next report. */
  window: Interval;
  kwh: number;
  meanOutdoor: number;
  degreeDays: number;
  /** kWh per degree-day of the controller counter over the last `days` reports. */
  coefficient: number;
  days: number;
}

export interface ForecastCheck {
  forecastKwh: number;
  actualKwh: number;
}

/**
 * The controller counter's day in a report, when usable for ratios: reports stored before 17 Nov 2026 have
 * none, days with a power cut are not comparable, and mild days carry little signal (sun, internal gains).
 */
function usableCounterDay(r: DailyReport): { kwh: number; degreeDays: number } | null {
  const c = r.counterDay;
  return c && c.kwh !== null && !c.powerCut && c.degreeDays !== null && c.degreeDays >= MIN_DEGREE_DAYS ? { kwh: c.kwh, degreeDays: c.degreeDays } : null;
}

/**
 * Σ kWh ÷ Σ degree-days of the controller counter over the most recent reports (newest first), so that
 * colder days weigh more and the 1 kWh resolution averages out; `null` with fewer than `minDays` usable days.
 */
export function counterRatio(reports: readonly DailyReport[], minDays = 1): CounterRatio | null {
  const usable = reports.map(usableCounterDay).filter((d) => d !== null).slice(0, FORECAST_HISTORY_DAYS);
  if (usable.length < minDays) return null;
  const kwh = usable.reduce((s, d) => s + d.kwh, 0);
  const dd = usable.reduce((s, d) => s + d.degreeDays, 0);
  return { kwh, degreeDays: dd, kwhPerDegreeDay: kwh / dd, days: usable.length };
}

/** Coefficient of the forecast: the counter ratio with at least FORECAST_MIN_DAYS days. */
export function coefficient(reports: readonly DailyReport[]): { value: number; days: number } | null {
  const r = counterRatio(reports, FORECAST_MIN_DAYS);
  return r === null ? null : { value: r.kwhPerDegreeDay, days: r.days };
}

/** Forecast of a calendar day (`window`, 00–24) from the hourly Open-Meteo forecast; `null` without enough data. */
export function forecastWindow(
  reports: readonly DailyReport[],
  hourly: readonly { ts: number; temp: number }[],
  window: Interval,
): Forecast | null {
  const c = coefficient(reports);
  const temps = hourly.filter((h) => h.ts >= window.start && h.ts < window.end).map((h) => h.temp);
  const meanOutdoor = temps.length >= MIN_FORECAST_HOURS ? mean(temps) : null;
  if (c === null || meanOutdoor === null) return null;
  const dd = degreeDays(meanOutdoor);
  return { window, kwh: c.value * dd, meanOutdoor, degreeDays: dd, coefficient: c.value, days: c.days };
}

/** Yesterday's forecast against the counter step of the same calendar day. */
export function checkForecast(previous: DailyReport | null, current: DailyReport): ForecastCheck | null {
  const forecast = previous?.forecast;
  const day = current.counterDay;
  if (!forecast || !day || day.kwh === null || forecast.window.start !== day.window.start) return null;
  return { forecastKwh: forecast.kwh, actualKwh: day.kwh };
}
