import type { UnixSeconds } from '../analytics/types.ts';

/**
 * A SolarEdge grid meter known to read wrong, measured against the distributor's meter: its import
 * and export are `scale` times the real ones plus `offsetWh` per quarter (a small constant it adds),
 * until `until` (when the meter was fixed; unset = still wrong). Read values are kept as SolarEdge
 * gives them; the correction applies when they are used, so it can be changed or removed later.
 */
export interface GridCorrection {
  scale: number;
  offsetWh: number;
  until?: UnixSeconds;
}

/** Real energy of a quarter from the read one: max(0, read − offset) / scale, before `until`. */
export function correctGridWh(wh: number | null, ts: UnixSeconds, correction: GridCorrection | undefined): number | null {
  if (wh === null || !correction || (correction.until !== undefined && ts >= correction.until)) return wh;
  return Math.max(0, wh - correction.offsetWh) / correction.scale;
}
