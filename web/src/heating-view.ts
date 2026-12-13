/**
 * Figures of the Riscaldamento section worked out from the daily reports and the cycles. Pure,
 * without imports: the root tests load it directly.
 */

/** The fields of a daily report (src/report/daily.ts) this file reads. */
export interface DayReport {
  counterDay?: {
    date: string;
    kwh: number | null;
    powerCut?: boolean;
    meanOutdoor: number | null;
    degreeDays: number | null;
    kwhPerDegreeDay: number | null;
    compressorKwh: number | null;
  } | null;
  cycles: { count: number; avgSec: number | null; minSec: number | null };
}

export interface HeatingDay {
  /** Calendar day (YYYY-MM-DD) the controller counter refers to. */
  date: string;
  kwh: number | null;
  degreeDays: number | null;
  kwhPerDegreeDay: number | null;
  compressorKwh: number | null;
  meanOutdoor: number | null;
  powerCut: boolean;
  cycles: { count: number; avgSec: number | null; minSec: number | null };
}

/**
 * One row per calendar day of [first, last]. The controller counter steps after midnight, so the
 * report published on day D holds day D−1 (its `counterDay`); older reports without it keep their date.
 * Where the two meet (15 November 2026) a day has two reports: the one with the counter wins.
 */
export function heatingDays(reports: readonly { date: string; data: DayReport }[], first: string, last: string): HeatingDay[] {
  const byDay = new Map<string, HeatingDay & { counter: boolean }>();
  for (const { date, data } of reports) {
    const c = data.counterDay ?? null;
    const day = {
      date: c?.date ?? date,
      kwh: c?.kwh ?? null,
      degreeDays: c?.degreeDays ?? null,
      kwhPerDegreeDay: c?.kwhPerDegreeDay ?? null,
      compressorKwh: c?.compressorKwh ?? null,
      meanOutdoor: c?.meanOutdoor ?? null,
      powerCut: c?.powerCut === true,
      cycles: data.cycles,
      counter: c !== null,
    };
    const other = byDay.get(day.date);
    if (!other || (day.counter && !other.counter)) byDay.set(day.date, day);
  }
  return [...byDay.values()]
    .map(({ counter: _counter, ...day }) => day)
    .filter((d) => d.date >= first && d.date <= last)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * kWh per degree-day of the period: the counter's kWh over the degree-days, on the days that have
 * both and were not cut short (a power cut stops the counter). Null without such days.
 */
export function periodKwhPerDegreeDay(days: readonly HeatingDay[]): { value: number; days: number } | null {
  const usable = days.filter((d) => d.kwh !== null && d.degreeDays !== null && d.degreeDays > 0 && !d.powerCut);
  const degreeDays = usable.reduce((a, d) => a + d.degreeDays!, 0);
  if (usable.length === 0 || degreeDays <= 0) return null;
  return { value: usable.reduce((a, d) => a + d.kwh!, 0) / degreeDays, days: usable.length };
}

/** The span a cycle opens on: the cycle with some time around it, at least 20 minutes a side. */
export function cycleSpan(start: number, end: number): { from: number; to: number } {
  const margin = Math.max(20 * 60, Math.round((end - start) / 2));
  return { from: start - margin, to: end + margin };
}

/** Old setup, 1–8 November 2026: ~33 kWh in 8 days (brief), mean 10.3 °C and 77.5 degree-days (Open-Meteo). */
export const OLD_SETUP = { kwhPerDay: 33 / 8, meanOutdoor: 10.3, degreeDaysPerDay: 77.5 / 8, kwhPerDegreeDay: 33 / 77.5 };
