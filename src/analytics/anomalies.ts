import type { Cycle } from './cycles.ts';
import type { Interval, UnixSeconds } from './types.ts';

/** One process poll, already mapped from ebusd messages to logical values. `null` = unreadable. */
export interface ProcessRow {
  ts: UnixSeconds;
  compressorOn: boolean | null;
  flowTemp: number | null;
  returnTemp: number | null;
  /** Flow requested by the controller (heating curve); 0 when the circuit has no demand. */
  flowSetpoint: number | null;
  outdoorTemp: number | null;
  heaterOn: boolean | null;
  /** Controller/heat pump error code; 0 = no error. */
  errorCode: number | null;
}

export interface AnomalyThresholds {
  /** Brief: cycles under 10–15 minutes are a problem. */
  shortCycleSec: number;
  /** Brief: 4–5 °C at steady state is fine, 8–10 °C means low flow. */
  maxDeltaT: number;
  /** How long the flow/return gap must last, to ignore start-up transients. Assumption, to tune on real data. */
  deltaTMinSec: number;
  /**
   * Brief: "mandata attuale stabilmente sopra la corretta", where the brief's "corretta" turned out to
   * be the measured flow, about 2 °C above the controller's request. Judged on the mean of each cycle
   * against the request: the heat pump's own target falls during a cycle, so comparing minutes against
   * it flagged the longest, most efficient cycles. On 69 cycles (14–23 Nov 2026) the mean excess was
   * 3.1 °C (median), 3.8 °C at most: the oversized heat pump always overshoots at minimum output.
   */
  flowAboveRequestMargin: number;
  /** Current outdoor shutdown threshold (AT) of the heating circuit, read from the controller. */
  outdoorShutdown: number;
  outdoorAboveShutdownMinSec: number;
}

export const DEFAULT_THRESHOLDS: Omit<AnomalyThresholds, 'outdoorShutdown'> = {
  shortCycleSec: 15 * 60,
  maxDeltaT: 8,
  deltaTMinSec: 10 * 60,
  flowAboveRequestMargin: 5,
  outdoorAboveShutdownMinSec: 15 * 60,
};

export type AnomalyKind =
  | 'short_cycle'
  | 'high_delta_t'
  | 'flow_above_request'
  | 'running_above_shutdown'
  | 'heater_on'
  | 'controller_error';

export interface Anomaly extends Interval {
  kind: AnomalyKind;
}

/**
 * Intervals where `predicate` holds on consecutive rows (sorted by time) for at least `minSec`.
 * A data gap longer than `maxGapSec` or a row where the predicate cannot be evaluated breaks the run.
 */
export function sustained(
  rows: readonly ProcessRow[],
  predicate: (row: ProcessRow) => boolean,
  minSec: number,
  maxGapSec: number,
): Interval[] {
  const result: Interval[] = [];
  let run: Interval | undefined;
  const close = () => {
    if (run && run.end - run.start >= minSec) result.push(run);
    run = undefined;
  };
  for (const row of rows) {
    const holds = predicate(row);
    if (run && (!holds || row.ts - run.end > maxGapSec)) close();
    if (holds) {
      if (run) run.end = row.ts;
      else run = { start: row.ts, end: row.ts };
    }
  }
  close();
  return result;
}

/**
 * Mean of flow minus requested flow over the running minutes of a cycle, `null` when no minute has
 * both values. Minutes with no request (0, outdoor shutdown) are left out.
 */
export function flowExcess(rows: readonly ProcessRow[], cycle: Cycle): number | null {
  if (cycle.end === undefined) return null;
  let sum = 0;
  let n = 0;
  for (const r of rows) {
    if (r.ts < cycle.start || r.ts >= cycle.end || r.compressorOn !== true) continue;
    if (r.flowTemp === null || r.flowSetpoint === null || r.flowSetpoint <= 0) continue;
    sum += r.flowTemp - r.flowSetpoint;
    n++;
  }
  return n === 0 ? null : sum / n;
}

/** Bus loss is not detected here: the poller records it as a `bus_down` event. */
export function detectAnomalies(
  rows: readonly ProcessRow[],
  cycles: readonly Cycle[],
  t: AnomalyThresholds,
  maxGapSec: number,
): Anomaly[] {
  const anomalies: Anomaly[] = [];
  const add = (kind: AnomalyKind, intervals: Interval[]) => {
    for (const i of intervals) anomalies.push({ kind, ...i });
  };

  for (const c of cycles) {
    if (!c.complete || c.end === undefined) continue;
    if (c.end - c.start < t.shortCycleSec) {
      anomalies.push({ kind: 'short_cycle', start: c.start, end: c.end });
    }
    const excess = flowExcess(rows, c);
    if (excess !== null && excess > t.flowAboveRequestMargin) {
      anomalies.push({ kind: 'flow_above_request', start: c.start, end: c.end });
    }
  }

  add(
    'high_delta_t',
    sustained(
      rows,
      (r) => r.compressorOn === true && r.flowTemp !== null && r.returnTemp !== null && r.flowTemp - r.returnTemp > t.maxDeltaT,
      t.deltaTMinSec,
      maxGapSec,
    ),
  );
  add(
    'running_above_shutdown',
    sustained(
      rows,
      (r) => r.compressorOn === true && r.outdoorTemp !== null && r.outdoorTemp > t.outdoorShutdown,
      t.outdoorAboveShutdownMinSec,
      maxGapSec,
    ),
  );
  add('heater_on', sustained(rows, (r) => r.heaterOn === true, 0, maxGapSec));
  add('controller_error', sustained(rows, (r) => r.errorCode !== null && r.errorCode !== 0, 0, maxGapSec));

  return anomalies.sort((a, b) => a.start - b.start);
}
