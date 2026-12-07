import type { UnixSeconds } from './types.ts';

export interface ValueSample {
  ts: UnixSeconds;
  value: number | null;
}

export interface HourlyStat {
  /** Start of the UTC hour. UTC buckets are unaffected by daylight saving time. */
  hour: UnixSeconds;
  avg: number;
  min: number;
  max: number;
  /** Number of readings in the hour: a low count flags an hour with missing data. */
  count: number;
}

/** Hourly statistics of one column; hours without any readable value are omitted. */
export function hourlyAggregate(samples: readonly ValueSample[]): HourlyStat[] {
  const buckets = new Map<UnixSeconds, { sum: number; min: number; max: number; count: number }>();
  for (const s of samples) {
    if (s.value === null) continue;
    const hour = Math.floor(s.ts / 3600) * 3600;
    const b = buckets.get(hour);
    if (b) {
      b.sum += s.value;
      b.min = Math.min(b.min, s.value);
      b.max = Math.max(b.max, s.value);
      b.count++;
    } else {
      buckets.set(hour, { sum: s.value, min: s.value, max: s.value, count: 1 });
    }
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([hour, b]) => ({ hour, avg: b.sum / b.count, min: b.min, max: b.max, count: b.count }));
}
