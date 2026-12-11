import type { UnixSeconds } from '../analytics/types.ts';

/**
 * Figures of a heat-pump water heater (aroSTOR) from its plug readings, one per minute. Pure functions.
 * Thresholds from its manual and the first readings: standby ~2 W, compressor ~0.5 kW,
 * immersion heater 1.5 kW on top (2.2 kW at most).
 */
export const RUNNING_W = 150;
export const HEATER_W = 1200;
/** A reading stands for the time until the next one when that is at most this long; beyond, the gap is missing data. */
export const MAX_GAP_SEC = 180;
/** What a reading stands for before a gap or at the end: one reading a minute. */
const READING_SEC = 60;

export interface PlugRow {
  ts: UnixSeconds;
  powerW: number;
}

export interface Run {
  start: UnixSeconds;
  end: UnixSeconds;
}

export interface DhwSummary {
  kwh: number;
  /** Share of the span covered by readings, 0–1. */
  coverage: number;
  cycles: { count: number; avgSec: number | null; maxSec: number | null };
  heater: { starts: number; sec: number; kwh: number };
  /** Median power while not running (electronics, standby). */
  standbyW: number | null;
}

/** Time each reading stands for: until the next one if that is close, else its own minute; never past `to`. */
function spans(rows: readonly PlugRow[], to: UnixSeconds): number[] {
  return rows.map((r, i) => {
    const next = rows[i + 1]?.ts;
    const own = next !== undefined && next - r.ts <= MAX_GAP_SEC ? next - r.ts : READING_SEC;
    return Math.max(0, Math.min(own, to - r.ts));
  });
}

/** Stretches above `thresholdW`; a gap in the readings longer than MAX_GAP_SEC ends a stretch. */
export function runsAbove(rows: readonly PlugRow[], thresholdW: number, to: UnixSeconds): Run[] {
  const dt = spans(rows, to);
  const runs: Run[] = [];
  let current: Run | null = null;
  rows.forEach((r, i) => {
    const continues = current !== null && r.ts - current.end <= MAX_GAP_SEC;
    if (r.powerW >= thresholdW) {
      if (current && continues) current.end = r.ts + dt[i]!;
      else {
        if (current) runs.push(current);
        current = { start: r.ts, end: r.ts + dt[i]! };
      }
    } else if (current) {
      runs.push(current);
      current = null;
    }
  });
  if (current) runs.push(current);
  return runs;
}

export function summarizeDhw(rows: readonly PlugRow[], from: UnixSeconds, to: UnixSeconds): DhwSummary {
  const inSpan = rows.filter((r) => r.ts >= from && r.ts < to);
  const dt = spans(inSpan, to);
  let wh = 0;
  let heaterWh = 0;
  let covered = 0;
  const idle: number[] = [];
  // Compressor share while the heater is on: the last reading with the compressor alone in the same
  // running stretch; 0 when the heater started on its own (e.g. in very cold air).
  let compressorW = 0;
  inSpan.forEach((r, i) => {
    wh += (r.powerW * dt[i]!) / 3600;
    covered += dt[i]!;
    const previous = inSpan[i - 1];
    if (r.powerW < RUNNING_W || (previous !== undefined && r.ts - previous.ts > MAX_GAP_SEC)) compressorW = 0;
    if (r.powerW >= RUNNING_W && r.powerW < HEATER_W) compressorW = r.powerW;
    if (r.powerW >= HEATER_W) heaterWh += (Math.max(0, r.powerW - compressorW) * dt[i]!) / 3600;
    if (r.powerW < RUNNING_W) idle.push(r.powerW);
  });
  const cycles = runsAbove(inSpan, RUNNING_W, to);
  const heater = runsAbove(inSpan, HEATER_W, to);
  const durations = cycles.map((c) => c.end - c.start);
  idle.sort((a, b) => a - b);
  return {
    kwh: wh / 1000,
    coverage: to > from ? Math.min(1, covered / (to - from)) : 0,
    cycles: {
      count: cycles.length,
      avgSec: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
      maxSec: durations.length ? Math.max(...durations) : null,
    },
    heater: { starts: heater.length, sec: heater.reduce((a, h) => a + h.end - h.start, 0), kwh: heaterWh / 1000 },
    standbyW: idle.length ? idle[Math.floor(idle.length / 2)]! : null,
  };
}

/** Above this the recirculation pump is running: its plug reads exactly 0 W when switched off (11 Dec 2026). */
export const RECIRC_ON_W = 1;

export interface RecircSummary {
  starts: number;
  sec: number;
  kwh: number;
  runs: Run[];
}

/** Runs of the recirculation pump (switched by a motion-sensor routine, 5 minutes each). */
export function summarizeRecirc(rows: readonly PlugRow[], from: UnixSeconds, to: UnixSeconds): RecircSummary {
  const inSpan = rows.filter((r) => r.ts >= from && r.ts < to);
  const runs = runsAbove(inSpan, RECIRC_ON_W, to);
  const dt = spans(inSpan, to);
  const wh = inSpan.reduce((sum, r, i) => sum + (r.powerW * dt[i]!) / 3600, 0);
  return { starts: runs.length, sec: runs.reduce((a, r) => a + r.end - r.start, 0), kwh: wh / 1000, runs };
}

/** Average and peak power per quarter hour, for the charts over more than two days. */
export function quarterAverages(rows: readonly PlugRow[]): { ts: UnixSeconds[]; avgW: number[]; maxW: number[] } {
  const buckets = new Map<UnixSeconds, { sum: number; n: number; max: number }>();
  for (const r of rows) {
    const q = Math.floor(r.ts / 900) * 900;
    const b = buckets.get(q) ?? { sum: 0, n: 0, max: 0 };
    b.sum += r.powerW;
    b.n++;
    b.max = Math.max(b.max, r.powerW);
    buckets.set(q, b);
  }
  const ts = [...buckets.keys()].sort((a, b) => a - b);
  return { ts, avgW: ts.map((q) => buckets.get(q)!.sum / buckets.get(q)!.n), maxW: ts.map((q) => buckets.get(q)!.max) };
}
