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
    heater: { starts: number; sec: number; kwh: number };
    standbyW: number | null;
  };
  series: { resolution: 'raw' | 'quarter'; ts: number[]; powerW: number[] };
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
