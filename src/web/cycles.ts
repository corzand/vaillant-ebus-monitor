import { DEFAULT_THRESHOLDS } from '../analytics/anomalies.ts';
import { integrateKwh } from '../analytics/energy.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { MAX_GAP_SEC } from '../report/daily.ts';
import type { Db } from '../store/db.ts';
import { listEvents, seriesRaw } from '../store/queries.ts';

/**
 * `GET /api/cycles`: the compressor cycles that start in a span, most recent first, each with its
 * energy, mean flow and outdoor temperature from the minute readings. The analysis stores a cycle
 * once it has ended (event `cycle`), so the running one is not listed.
 */

/** Cycles listed at most: the newest ones (a season has more than a thousand). */
export const CYCLE_LIST_MAX = 100;

export interface CycleRow {
  start: UnixSeconds;
  end: UnixSeconds;
  durationSec: number;
  /** Electric energy of the compressor (sum of the instant power); null without readings. */
  kwh: number | null;
  meanFlow: number | null;
  meanOutdoor: number | null;
  /** Steady electric power after the ramp, and whether it is the low regime (src/analytics/regime.ts). */
  steadyKw: number | null;
  lowRegime: boolean | null;
  /** Pause before the start; null for the first cycle the analysis saw. */
  offBeforeSec: number | null;
}

const COLS = ['electricPower', 'flowTemp', 'outdoorTemp'] as const;

function processColumns(db: Db): Set<string> {
  return new Set((db.prepare('PRAGMA table_info(process)').all() as { name: string }[]).map((c) => c.name));
}

const mean = (values: readonly (number | null)[]): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0) / known.length;
};

/** First index of `ts` (sorted) at or after `t`. */
function lowerBound(ts: readonly number[], t: number): number {
  let lo = 0;
  let hi = ts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function cyclesAnswer(db: Db, from: UnixSeconds, to: UnixSeconds): { total: number; shortSec: number; cycles: CycleRow[] } {
  const total = (db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'cycle' AND ts >= ? AND ts < ? AND ts_end IS NOT NULL").get(from, to) as { n: number }).n;
  const listed = listEvents(db, from, to, ['cycle'])
    .filter((e) => e.tsEnd !== null)
    .slice(0, CYCLE_LIST_MAX);
  const shortSec = DEFAULT_THRESHOLDS.shortCycleSec;
  if (listed.length === 0) return { total, shortSec, cycles: [] };

  const available = processColumns(db);
  const cols = COLS.filter((c) => available.has(c));
  const first = Math.min(...listed.map((e) => e.ts));
  const last = Math.max(...listed.map((e) => e.tsEnd!));
  const rows = cols.length > 0 ? seriesRaw(db, 'process', cols, first, last + 1) : { ts: [], values: {} as Record<string, (number | null)[]> };
  const column = (key: string) => rows.values[key] ?? rows.ts.map(() => null);

  const cycles = listed.map((e): CycleRow => {
    const end = e.tsEnd!;
    const a = lowerBound(rows.ts, e.ts);
    const b = lowerBound(rows.ts, end);
    const ts = rows.ts.slice(a, b);
    const power = column('electricPower').slice(a, b);
    const samples = ts.map((t, i) => ({ ts: t, kw: power[i] ?? null }));
    // The last reading stands until the cycle's end.
    if (samples.length > 0) samples.push({ ts: end, kw: null });
    const energy = samples.some((s) => s.kw !== null) ? integrateKwh(samples, MAX_GAP_SEC).kwh : null;
    const d = (e.data ?? {}) as { steadyKw?: number | null; lowRegime?: boolean | null; offBeforeSec?: number | null };
    return {
      start: e.ts,
      end,
      durationSec: end - e.ts,
      kwh: energy,
      meanFlow: mean(column('flowTemp').slice(a, b)),
      meanOutdoor: mean(column('outdoorTemp').slice(a, b)),
      steadyKw: d.steadyKw ?? null,
      lowRegime: d.lowRegime ?? null,
      offBeforeSec: d.offBeforeSec ?? null,
    };
  });
  return { total, shortSec, cycles };
}
