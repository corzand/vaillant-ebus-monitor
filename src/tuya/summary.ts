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
  /** The immersion heater: its starts, time on and own energy, and each of its runs. */
  heater: { starts: number; sec: number; kwh: number; runs: (Run & { kwh: number })[] };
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
  const heaterWhAt = inSpan.map(() => 0);
  inSpan.forEach((r, i) => {
    wh += (r.powerW * dt[i]!) / 3600;
    covered += dt[i]!;
    const previous = inSpan[i - 1];
    if (r.powerW < RUNNING_W || (previous !== undefined && r.ts - previous.ts > MAX_GAP_SEC)) compressorW = 0;
    if (r.powerW >= RUNNING_W && r.powerW < HEATER_W) compressorW = r.powerW;
    if (r.powerW >= HEATER_W) heaterWhAt[i] = (Math.max(0, r.powerW - compressorW) * dt[i]!) / 3600;
    heaterWh += heaterWhAt[i]!;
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
    heater: {
      starts: heater.length,
      sec: heater.reduce((a, h) => a + h.end - h.start, 0),
      kwh: heaterWh / 1000,
      runs: heater.map((h) => ({ ...h, kwh: inSpan.reduce((sum, r, i) => (r.ts >= h.start && r.ts < h.end ? sum + heaterWhAt[i]! : sum), 0) / 1000 })),
    },
    standbyW: idle.length ? idle[Math.floor(idle.length / 2)]! : null,
  };
}

/** First index of the rows (sorted) at or after `t`. */
function firstAtOrAfter(rows: readonly PlugRow[], t: UnixSeconds): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid]!.ts < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Above this the electric radiator is heating: its thermostat alone draws about 2 W, heating 500 W (27 Dec 2026). */
export const RADIATOR_ON_W = 50;

export interface RadiatorSummary {
  kwh: number;
  /** Share of the span covered by readings, 0–1. */
  coverage: number;
  /** Time spent heating; between two pulls of the thermostat it draws almost nothing. */
  heatingSec: number;
  /** Highest power read; null without readings. */
  maxW: number | null;
}

export function summarizeRadiator(rows: readonly PlugRow[], from: UnixSeconds, to: UnixSeconds): RadiatorSummary {
  const inSpan = rows.filter((r) => r.ts >= from && r.ts < to);
  const dt = spans(inSpan, to);
  let wh = 0;
  let covered = 0;
  let heatingSec = 0;
  let maxW: number | null = null;
  inSpan.forEach((r, i) => {
    wh += (r.powerW * dt[i]!) / 3600;
    covered += dt[i]!;
    if (r.powerW >= RADIATOR_ON_W) heatingSec += dt[i]!;
    maxW = Math.max(maxW ?? 0, r.powerW);
  });
  return { kwh: wh / 1000, coverage: to > from ? Math.min(1, covered / (to - from)) : 0, heatingSec, maxW };
}

export interface DhwDay {
  /** The day's local midnight. */
  ts: UnixSeconds;
  kwh: number;
  heaterKwh: number;
  coverage: number;
}

/**
 * The readings day by day over [from, to), each day's given to `figures`: `dayStarts` are the local
 * midnights, the first at or before `from`. The first and last days count only their part inside the span.
 */
function byDay<T>(rows: readonly PlugRow[], dayStarts: readonly UnixSeconds[], from: UnixSeconds, to: UnixSeconds, figures: (rows: readonly PlugRow[], from: UnixSeconds, to: UnixSeconds) => T): (T & { ts: UnixSeconds })[] {
  return dayStarts
    .map((start, i) => ({ ts: start, a: Math.max(from, start), b: Math.min(to, dayStarts[i + 1] ?? to) }))
    .filter((d) => d.a < d.b)
    .map(({ ts, a, b }) => ({ ts, ...figures(rows.slice(firstAtOrAfter(rows, a), firstAtOrAfter(rows, b)), a, b) }));
}

/** The water heater day by day. */
export function dhwDays(rows: readonly PlugRow[], dayStarts: readonly UnixSeconds[], from: UnixSeconds, to: UnixSeconds): DhwDay[] {
  return byDay(rows, dayStarts, from, to, (r, a, b) => {
    const s = summarizeDhw(r, a, b);
    return { kwh: s.kwh, heaterKwh: s.heater.kwh, coverage: s.coverage };
  });
}

/** The electric radiator day by day. */
export function radiatorDays(rows: readonly PlugRow[], dayStarts: readonly UnixSeconds[], from: UnixSeconds, to: UnixSeconds): (RadiatorSummary & { ts: UnixSeconds })[] {
  return byDay(rows, dayStarts, from, to, summarizeRadiator);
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
