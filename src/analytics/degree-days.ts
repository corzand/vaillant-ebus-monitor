/** Base temperature used in the brief: kWh ÷ (20 − mean outdoor temperature). */
export const DEGREE_DAY_BASE = 20;

export function degreeDays(meanOutdoor: number, base: number = DEGREE_DAY_BASE): number {
  return Math.max(0, base - meanOutdoor);
}

/** Energy normalised on degree-days; `null` on days without heating degree-days. */
export function kwhPerDegreeDay(kwh: number, meanOutdoor: number, base: number = DEGREE_DAY_BASE): number | null {
  const dd = degreeDays(meanOutdoor, base);
  return dd > 0 ? kwh / dd : null;
}

/** Mean of the known values; `null` when there is none. */
export function mean(values: readonly (number | null)[]): number | null {
  let sum = 0;
  let count = 0;
  for (const v of values) {
    if (v === null) continue;
    sum += v;
    count++;
  }
  return count > 0 ? sum / count : null;
}
