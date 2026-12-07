import type { UnixSeconds } from './types.ts';

/**
 * Steady electric power of a compressor cycle, to tell apart the two regimes seen so far: 0.5–0.6 kW in
 * the 69 cycles of 14–23 Nov 2026, 0.3 kW (with 1.8 kW of heat instead of 2.6–2.9) in the 7-hour cycle
 * of 18 Nov. The power reading has 0.1 kW steps.
 */
export const LOW_REGIME_MAX_KW = 0.4;
/** The start ramp (up to 56 % modulation for 5–6 minutes) is left out of the steady power. */
export const RAMP_SEC = 600;
/** Running minutes after the ramp needed to judge a cycle. */
export const MIN_STEADY_SAMPLES = 10;

export interface RegimeSample {
  ts: UnixSeconds;
  /** Compressor modulation, %. */
  modulation: number | null;
  /** Electric power of the heat pump, kW. */
  power: number | null;
}

export interface CycleRegime {
  /** Median electric power after the ramp, compressor running; `null` with too few minutes. */
  steadyKw: number | null;
  /** Highest modulation during the ramp. */
  peakModulation: number | null;
  /** `null` when the steady power is unknown. */
  lowRegime: boolean | null;
}

/** Regime of the cycle running from `start` (included) to `end` (excluded). */
export function cycleRegime(samples: readonly RegimeSample[], start: UnixSeconds, end: UnixSeconds): CycleRegime {
  const steady: number[] = [];
  let peak: number | null = null;
  for (const s of samples) {
    if (s.ts < start || s.ts >= end) continue;
    if (s.ts < start + RAMP_SEC) {
      if (s.modulation !== null && (peak === null || s.modulation > peak)) peak = s.modulation;
      continue;
    }
    if (s.power === null) continue;
    const running = s.modulation === null ? s.power > 0.1 : s.modulation > 0;
    if (running) steady.push(s.power);
  }
  if (steady.length < MIN_STEADY_SAMPLES) return { steadyKw: null, peakModulation: peak, lowRegime: null };
  const steadyKw = Math.round(median(steady) * 1000) / 1000;
  return { steadyKw, peakModulation: peak, lowRegime: steadyKw <= LOW_REGIME_MAX_KW };
}

/**
 * Non-low minutes tolerated inside a low-regime stretch. On 3 Dec 2026 the stretch from 05:16 to 09:35
 * was broken only by defrosts (3 minutes at 0.6–0.9 kW) and single minutes at 0.5 kW.
 */
export const LOW_STRETCH_MAX_BREAK_SEC = 5 * 60;
/** Shortest stretch that counts as low regime: scattered minutes at 0.4 kW happen in normal cycles too. */
export const LOW_STRETCH_MIN_SEC = 20 * 60;

export interface LowStretch {
  start: UnixSeconds;
  /** Excluded: one minute after the last low-power reading. */
  end: UnixSeconds;
  /** Median electric power of the running minutes in the stretch, breaks included. */
  steadyKw: number;
}

/**
 * Stretches of low regime inside the cycle from `start` to `end`: running minutes after the start ramp
 * at up to 0.4 kW, joined across breaks of at most 5 minutes, at least 20 minutes long. A cycle can
 * switch regime half way: on 3 Dec 2026 a 9-hour cycle ran 4 hours at 0.6 kW, then 4 h 20 at
 * 0.3–0.4 kW after a defrost, then at 0.6 kW again. Its median power (0.6 kW) hides the change.
 */
export function lowRegimeStretches(samples: readonly RegimeSample[], start: UnixSeconds, end: UnixSeconds): LowStretch[] {
  const stretches: LowStretch[] = [];
  let first: UnixSeconds | null = null;
  let last: UnixSeconds = 0;
  const close = () => {
    if (first !== null && last + 60 - first >= LOW_STRETCH_MIN_SEC) {
      const powers = samples.filter((s) => s.ts >= first! && s.ts <= last && s.power !== null && isRunning(s)).map((s) => s.power!);
      stretches.push({ start: first, end: last + 60, steadyKw: Math.round(median(powers) * 1000) / 1000 });
    }
    first = null;
  };
  for (const s of samples) {
    if (s.ts < start + RAMP_SEC || s.ts >= end) continue;
    if (s.power === null || !isRunning(s) || s.power > LOW_REGIME_MAX_KW) continue;
    if (first !== null && s.ts - last - 60 > LOW_STRETCH_MAX_BREAK_SEC) close();
    if (first === null) first = s.ts;
    last = s.ts;
  }
  close();
  return stretches;
}

function isRunning(s: RegimeSample): boolean {
  return s.modulation === null ? s.power !== null && s.power > 0.1 : s.modulation > 0;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}
