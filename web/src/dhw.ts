/** Water heater (aroSTOR) figures of the dashboard: types of `GET /api/dhw` and pure helpers. */

export interface DhwAnswer {
  status: {
    lastReadingTs: number | null;
    lastReading: { powerW: number; voltageV: number; currentA: number } | null;
    failuresInARow: number;
    lastError: string | null;
  };
  summary: {
    kwh: number;
    coverage: number;
    cycles: { count: number; avgSec: number | null; maxSec: number | null };
    heater: { starts: number; sec: number; kwh: number; runs: { start: number; end: number; kwh: number }[] };
    standbyW: number | null;
  };
  series: { resolution: 'raw' | 'quarter'; ts: number[]; powerW: number[] };
  /** Day by day over more than two days (from local midnights); null on shorter spans. */
  days: { ts: number; kwh: number; heaterKwh: number; coverage: number }[] | null;
  /** The probe on the hot pipe and the bathroom motions (up to two days); null when not read. */
  pipe: {
    status: { probe: { connected: boolean; lastTs: number | null; lastTemp: number | null }; motion: { streaming: boolean; lastTs: number | null } | null };
    readings: { ts: number; temp: number }[] | null;
    motions: number[] | null;
  } | null;
  /** null without the recirculation-pump plug. */
  recirc: {
    status: DhwAnswer['status'];
    summary: { starts: number; sec: number; kwh: number; runs: { start: number; end: number }[] };
  } | null;
}

/**
 * Inserts a null where two consecutive points are further apart than `maxGapSec`, so that the line
 * breaks over missing readings instead of joining them.
 */
export function withGaps(ts: readonly number[], values: readonly number[], maxGapSec: number): { ts: number[]; values: (number | null)[] } {
  const outTs: number[] = [];
  const outValues: (number | null)[] = [];
  ts.forEach((t, i) => {
    const previous = ts[i - 1];
    if (previous !== undefined && t - previous > maxGapSec) {
      outTs.push(previous + 1);
      outValues.push(null);
    }
    outTs.push(t);
    outValues.push(values[i] ?? null);
  });
  return { ts: outTs, values: outValues };
}

/** Past this a recirculation run is too long (the routine runs it 5 minutes): the dashboard warns. */
export const RECIRC_LONG_SEC = 20 * 60;

/** The longest run, in seconds; 0 without runs. */
export function longestRun(runs: readonly { start: number; end: number }[]): number {
  return runs.reduce((max, r) => Math.max(max, r.end - r.start), 0);
}

/** The mean length of the runs, in seconds; null without runs. */
export function averageRun(runs: readonly { start: number; end: number }[]): number | null {
  return runs.length === 0 ? null : runs.reduce((sum, r) => sum + r.end - r.start, 0) / runs.length;
}
