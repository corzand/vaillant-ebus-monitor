import type { UnixSeconds } from '../analytics/types.ts';
import type { Db } from '../store/db.ts';
import { aggregateHours, latestHourAggregated } from '../store/queries.ts';

/**
 * Aggregates the complete hours not yet aggregated. The last aggregated hour is recomputed as well,
 * so rows written late (buffer flushed after the hour ended) are included. Idempotent.
 */
export function runHourlyAggregation(db: Db, cols: readonly string[], now: UnixSeconds): number {
  const currentHour = Math.floor(now / 3600) * 3600;
  const last = latestHourAggregated(db);
  const first = (db.prepare('SELECT min(ts) AS ts FROM process').get() as { ts: number | null }).ts;
  const from = last ?? (first === null ? null : Math.floor(first / 3600) * 3600);
  if (from === null || from >= currentHour) return 0;
  return aggregateHours(db, cols, from, currentHour);
}
