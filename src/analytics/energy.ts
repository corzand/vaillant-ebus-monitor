import type { UnixSeconds } from './types.ts';

export interface PowerSample {
  ts: UnixSeconds;
  kw: number | null;
}

export interface Integral {
  kwh: number;
  /** Seconds actually covered by data: compare with the window length to judge reliability. */
  coveredSec: number;
}

/**
 * Energy from power samples sorted by time (left-rectangle rule: each sample holds until the next).
 * Intervals longer than `maxGapSec`, or starting at an unreadable sample, are skipped rather than guessed.
 */
export function integrateKwh(samples: readonly PowerSample[], maxGapSec: number): Integral {
  let kwh = 0;
  let coveredSec = 0;
  let prev: PowerSample | undefined;
  for (const s of samples) {
    if (prev && prev.kw !== null) {
      const dt = s.ts - prev.ts;
      if (dt > 0 && dt <= maxGapSec) {
        kwh += (prev.kw * dt) / 3600;
        coveredSec += dt;
      }
    }
    prev = s;
  }
  return { kwh, coveredSec };
}

/**
 * Total increase of a cumulative counter (energy, hours, starts) from readings sorted by time.
 * Unreadable values are skipped. A decrease is treated as a reset to zero, as the controller's
 * monthly energy counter does on the 1st: the increase after the reset is the new value itself.
 */
export function cumulativeIncrease(values: readonly (number | null)[]): number {
  let total = 0;
  let prev: number | undefined;
  for (const v of values) {
    if (v === null) continue;
    if (prev !== undefined) total += v >= prev ? v - prev : v;
    prev = v;
  }
  return total;
}

/** Coefficient of performance; `null` when the electric energy is too small to give a meaningful ratio. */
export function cop(thermalKwh: number, electricKwh: number, minElectricKwh = 0.05): number | null {
  return electricKwh >= minElectricKwh ? thermalKwh / electricKwh : null;
}
