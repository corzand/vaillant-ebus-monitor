import type { UnixSeconds } from './types.ts';

/**
 * Compressor state per poll. `on` must already be "producing heat":
 * the "temperature self-test" state (compressor stopped, pump sampling) maps to `false`.
 * `null` means the value could not be read.
 */
export interface CompressorSample {
  ts: UnixSeconds;
  on: boolean | null;
}

export interface Cycle {
  /** First sample seen running. */
  start: UnixSeconds;
  /** First sample seen stopped; `undefined` while the cycle is still running at the end of the data. */
  end: UnixSeconds | undefined;
  /** Both edges observed with no data gap inside the cycle: only complete cycles have a trustworthy duration. */
  complete: boolean;
}

/**
 * Detects compressor cycles from samples sorted by time.
 * Unreadable samples are skipped like missing ones: what counts is the interval between readable
 * samples. A gap longer than `maxGapSec` inside a cycle makes it incomplete: it is kept, but its
 * duration is not used in statistics. (On 14 Nov 2026 single unreadable minutes, caused by bus
 * timeouts, made every evening cycle incomplete.)
 */
export function detectCycles(samples: readonly CompressorSample[], maxGapSec: number): Cycle[] {
  const cycles: Cycle[] = [];
  let open: { start: UnixSeconds; uncertain: boolean } | undefined;
  let prev: CompressorSample | undefined;

  for (const s of samples) {
    if (s.on === null) continue;
    const gap = prev === undefined || s.ts - prev.ts > maxGapSec;
    if (open && gap) open.uncertain = true;

    if (s.on === true && !open) {
      open = { start: s.ts, uncertain: gap };
    } else if (s.on === false && open) {
      cycles.push({ start: open.start, end: s.ts, complete: !open.uncertain });
      open = undefined;
    }
    prev = s;
  }

  if (open) cycles.push({ start: open.start, end: undefined, complete: false });
  return cycles;
}

export interface CycleSummary {
  /** All cycles, complete or not. */
  count: number;
  completeCount: number;
  /** Over complete cycles only; `null` when there is none. */
  avgSec: number | null;
  minSec: number | null;
}

export function summarizeCycles(cycles: readonly Cycle[]): CycleSummary {
  const durations = cycles.flatMap((c) => (c.complete && c.end !== undefined ? [c.end - c.start] : []));
  return {
    count: cycles.length,
    completeCount: durations.length,
    avgSec: durations.length > 0 ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
    minSec: durations.length > 0 ? Math.min(...durations) : null,
  };
}
