import type { Interval, UnixSeconds } from './types.ts';

export const HOME_TIME_ZONE = 'Europe/Rome';

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Offset of `timeZone` from UTC at the given instant, in seconds (Europe/Rome: 3600 or 7200). */
export function timeZoneOffsetSec(utc: UnixSeconds, timeZone: string): number {
  const parts = formatter(timeZone).formatToParts(new Date(utc * 1000));
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value);
  const wallClockAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) / 1000;
  return wallClockAsUtc - utc;
}

/**
 * Offset of the home's local time at `ts`, cached per UTC day when it does not change within it
 * (every day but the two of the clock changes): a year of quarters costs a few hundred Intl calls.
 */
const homeOffsets = new Map<number, number | null>();
export function homeOffsetSec(ts: UnixSeconds): number {
  const day = Math.floor(ts / 86_400);
  let offset = homeOffsets.get(day);
  if (offset === undefined) {
    const first = timeZoneOffsetSec(day * 86_400, HOME_TIME_ZONE);
    offset = first === timeZoneOffsetSec(day * 86_400 + 86_399, HOME_TIME_ZONE) ? first : null;
    if (homeOffsets.size > 4000) homeOffsets.clear();
    homeOffsets.set(day, offset);
  }
  return offset ?? timeZoneOffsetSec(ts, HOME_TIME_ZONE);
}

/** Local calendar date (YYYY-MM-DD) of an instant. */
export function localDate(utc: UnixSeconds, timeZone: string = HOME_TIME_ZONE): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(utc * 1000));
}

/** UTC instant of a local wall-clock time. Not meant for times inside the spring-forward gap (02:00–03:00). */
export function localToUtc(year: number, month: number, day: number, hour: number, timeZone: string): UnixSeconds {
  const naive = Date.UTC(year, month - 1, day, hour) / 1000;
  const firstGuess = naive - timeZoneOffsetSec(naive, timeZone);
  // Second pass: the offset at the real instant may differ from the one at the naive guess near a DST change.
  return naive - timeZoneOffsetSec(firstGuess, timeZone);
}

/**
 * Window of the daily report published on `date` (YYYY-MM-DD, local): from `hour` of the previous day
 * to `hour` of `date`, local time. It lasts 23 or 25 hours on the days the clocks change.
 */
export function reportWindow(date: string, timeZone: string = HOME_TIME_ZONE, hour = 8): Interval {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error(`Invalid date, expected YYYY-MM-DD: ${date}`);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const previous = new Date(Date.UTC(year, month - 1, day - 1));
  return {
    start: localToUtc(previous.getUTCFullYear(), previous.getUTCMonth() + 1, previous.getUTCDate(), hour, timeZone),
    end: localToUtc(year, month, day, hour, timeZone),
  };
}
