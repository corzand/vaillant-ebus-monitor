import { detectAnomalies, DEFAULT_THRESHOLDS, type Anomaly, type ProcessRow } from '../analytics/anomalies.ts';
import { detectCycles } from '../analytics/cycles.ts';
import { ANALYSIS_COLUMNS, toProcessRow, type AnalysisColumn } from '../analytics/process-row.ts';
import { cycleRegime, lowRegimeStretches, type LowStretch, type RegimeSample } from '../analytics/regime.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { MAX_GAP_SEC } from '../report/daily.ts';
import type { Db } from '../store/db.ts';
import { insertEvent, seriesRaw } from '../store/queries.ts';

/** How far back anomalies are re-evaluated at each run (they are merged with the stored ones). */
const ANOMALY_WINDOW_SEC = 6 * 3600;
/** Without stored cycles, how far back to look for the first ones. */
const FIRST_CYCLE_LOOKBACK_SEC = 2 * 86_400;
/** Cap for a compressor running continuously for days. */
const MAX_CYCLE_LOOKBACK_SEC = 7 * 86_400;
/** How far back a defrost counts as the cause of a low-regime stretch (3 Dec 2026: 3 minutes). */
const DEFROST_LOOKBACK_SEC = 10 * 60;
/** Flow this much below the return, compressor running: the heat pump is taking heat from the water. */
const DEFROST_DELTA = 3;

/** A low-regime stretch, stored as a `low_regime` event, with clues to what started it. */
export interface LowRegimeEvent extends LowStretch {
  /** Mean outdoor temperature over the stretch. */
  outdoorTemp: number | null;
  /** A defrost in the 10 minutes before the stretch (3 Dec 2026: yes). */
  afterDefrost: boolean;
}

export interface AnalysisResult {
  newCycles: number;
  /** Low-regime stretches of the cycles stored by this run. */
  newLowRegimes: LowRegimeEvent[];
  /** Anomalies seen for the first time (to notify); extended ones are not repeated. */
  newAnomalies: Anomaly[];
}

/** A minute reading, for the anomalies and for the regime of the cycles. */
export interface AnalysisRow extends ProcessRow, RegimeSample {}

/** Minute readings from `from` (included) to `to` (excluded); columns missing from the table read as null. */
export function loadAnalysisRows(db: Db, from: UnixSeconds, to: UnixSeconds): AnalysisRow[] {
  const available = new Set((db.prepare('PRAGMA table_info(process)').all() as { name: string }[]).map((c) => c.name));
  const cols = ANALYSIS_COLUMNS.filter((c) => available.has(c));
  const raw = seriesRaw(db, 'process', cols, from, to);
  return raw.ts.map((ts, i) => {
    const values: Partial<Record<AnalysisColumn, number | null>> = {};
    for (const c of cols) values[c] = raw.values[c]![i] ?? null;
    return { ...toProcessRow(ts, values), modulation: values.compressorModulation ?? null, power: values.electricPower ?? null };
  });
}

/**
 * Stores completed compressor cycles and anomalies as events. Runs every 15 minutes on data already
 * written to the database; safe to run repeatedly (cycles are deduplicated, anomalies merged).
 */
export function runAnalysis(db: Db, now: UnixSeconds, outdoorShutdown: number): AnalysisResult {
  // --- cycles: incremental, from the end of the last stored cycle (a "stopped" sample) ----------
  const lastEnd = (db.prepare(`SELECT max(ts_end) AS t FROM events WHERE kind = 'cycle'`).get() as { t: number | null }).t;
  const cycleFrom = Math.max(lastEnd ?? now - FIRST_CYCLE_LOOKBACK_SEC, now - MAX_CYCLE_LOOKBACK_SEC);
  const cycleRows = loadAnalysisRows(db, cycleFrom, now + 1);
  const exists = db.prepare(`SELECT 1 FROM events WHERE kind = 'cycle' AND ts = ?`);
  let newCycles = 0;
  const newLowRegimes: LowRegimeEvent[] = [];
  let previousEnd = lastEnd;
  for (const c of detectCycles(cycleRows.map((r) => ({ ts: r.ts, on: r.compressorOn })), MAX_GAP_SEC)) {
    if (c.end === undefined) continue;
    if (c.complete && !exists.get(c.start)) {
      // The regime and the pause before each start, to find out what triggers the low regime (phase 3 plan).
      // A cycle can also switch regime half way (3 Dec 2026): those stretches are stored on their own.
      const stretches = lowRegimeStretches(cycleRows, c.start, c.end).map((s) => describeStretch(cycleRows, s));
      const data = {
        durationSec: c.end - c.start,
        ...cycleRegime(cycleRows, c.start, c.end),
        lowRegimeSec: stretches.reduce((sum, s) => sum + s.end - s.start, 0),
        offBeforeSec: previousEnd === null ? null : c.start - previousEnd,
      };
      insertEvent(db, 'cycle', c.start, data, c.end);
      for (const s of stretches) insertEvent(db, 'low_regime', s.start, { steadyKw: s.steadyKw, outdoorTemp: s.outdoorTemp, afterDefrost: s.afterDefrost }, s.end);
      newLowRegimes.push(...stretches);
      newCycles++;
    }
    previousEnd = c.end;
  }

  // --- anomalies: re-evaluated on a sliding window and merged with the stored ones ----------
  // The window reaches back to the end of the last stored cycle, so a cycle longer than the window
  // (7 h on 18 Nov 2026) is still seen whole, and judged, when it ends.
  const rows = loadAnalysisRows(db, Math.min(now - ANOMALY_WINDOW_SEC, cycleFrom), now + 1);
  const cycles = detectCycles(rows.map((r) => ({ ts: r.ts, on: r.compressorOn })), MAX_GAP_SEC);
  const anomalies = detectAnomalies(rows, cycles, { ...DEFAULT_THRESHOLDS, outdoorShutdown }, MAX_GAP_SEC);
  const overlapping = db.prepare(
    `SELECT id, ts_end AS tsEnd FROM events WHERE kind = 'anomaly' AND json_extract(data, '$.kind') = ? AND ts <= ? AND ts_end >= ? ORDER BY ts DESC LIMIT 1`,
  );
  const extend = db.prepare('UPDATE events SET ts_end = ? WHERE id = ?');
  const newAnomalies: Anomaly[] = [];
  for (const a of anomalies) {
    const existing = overlapping.get(a.kind, a.end, a.start - MAX_GAP_SEC) as { id: number; tsEnd: number } | undefined;
    if (existing) {
      if (a.end > existing.tsEnd) extend.run(a.end, existing.id);
      continue;
    }
    insertEvent(db, 'anomaly', a.start, { kind: a.kind }, a.end);
    newAnomalies.push(a);
  }
  return { newCycles, newLowRegimes, newAnomalies };
}

function describeStretch(rows: readonly AnalysisRow[], s: LowStretch): LowRegimeEvent {
  const outdoor = rows.filter((r) => r.ts >= s.start && r.ts < s.end && r.outdoorTemp !== null).map((r) => r.outdoorTemp!);
  const afterDefrost = rows.some(
    (r) => r.ts >= s.start - DEFROST_LOOKBACK_SEC && r.ts < s.start && r.compressorOn === true && r.flowTemp !== null && r.returnTemp !== null && r.flowTemp < r.returnTemp - DEFROST_DELTA,
  );
  const outdoorTemp = outdoor.length === 0 ? null : Math.round((outdoor.reduce((a, b) => a + b, 0) / outdoor.length) * 10) / 10;
  return { ...s, outdoorTemp, afterDefrost };
}

/** Deletes minute readings older than the retention (13 months by default). Aggregates and events stay. */
export function runRetention(db: Db, now: UnixSeconds, retentionDays: number): number {
  const result = db.prepare('DELETE FROM process WHERE ts < ?').run(now - retentionDays * 86_400);
  return Number(result.changes);
}
