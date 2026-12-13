import { HOME_TIME_ZONE, timeZoneOffsetSec } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';

/**
 * Italian time bands of electricity prices (ARERA, delibera 181/06), in local time:
 * - F1: Monday to Friday 08:00–19:00;
 * - F2: Monday to Friday 07:00–08:00 and 19:00–23:00, Saturday 07:00–23:00;
 * - F3: Monday to Saturday 23:00–07:00, Sunday and national holidays all day.
 */
export type Band = 'F1' | 'F2' | 'F3';
export const BANDS: readonly Band[] = ['F1', 'F2', 'F3'];

/** The national holidays of the bands: fixed dates (month, day) plus Easter Monday. */
const FIXED_HOLIDAYS = new Set(['1-1', '1-6', '4-25', '5-1', '6-2', '8-15', '11-1', '12-8', '12-25', '12-26']);

/** Easter Sunday of a Gregorian year (anonymous Gregorian algorithm). */
export function easterSunday(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

export function isHoliday(year: number, month: number, day: number): boolean {
  if (FIXED_HOLIDAYS.has(`${month}-${day}`)) return true;
  const easter = easterSunday(year);
  const monday = new Date(Date.UTC(year, easter.month - 1, easter.day + 1));
  return monday.getUTCMonth() + 1 === month && monday.getUTCDate() === day;
}

/**
 * Offset of local time at `ts`. Cached per UTC day when the offset does not change within it
 * (every day but the two of the clock changes): a year of quarters costs a few hundred Intl calls.
 */
const dayOffsets = new Map<number, number | null>();
function offsetAt(ts: UnixSeconds): number {
  const day = Math.floor(ts / 86_400);
  let offset = dayOffsets.get(day);
  if (offset === undefined) {
    const first = timeZoneOffsetSec(day * 86_400, HOME_TIME_ZONE);
    offset = first === timeZoneOffsetSec(day * 86_400 + 86_399, HOME_TIME_ZONE) ? first : null;
    if (dayOffsets.size > 4000) dayOffsets.clear();
    dayOffsets.set(day, offset);
  }
  return offset ?? timeZoneOffsetSec(ts, HOME_TIME_ZONE);
}

/** Band of the instant `ts` (for a quarter, its start: quarters never straddle two bands). */
export function timeBand(ts: UnixSeconds): Band {
  const local = new Date((ts + offsetAt(ts)) * 1000);
  const weekday = local.getUTCDay();
  const hour = local.getUTCHours();
  if (weekday === 0 || isHoliday(local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate())) return 'F3';
  if (hour < 7 || hour >= 23) return 'F3';
  if (weekday === 6) return 'F2';
  return hour >= 8 && hour < 19 ? 'F1' : 'F2';
}
