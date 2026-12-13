import type { UnixSeconds } from '../analytics/types.ts';
import type { GridCorrection } from '../solaredge/grid.ts';
import { solarRows } from '../solaredge/sync.ts';
import type { Db } from '../store/db.ts';
import { BANDS, timeBand, type Band } from '../tariff/bands.ts';

/** What the house took from the grid over a year, by time band: what an offer is priced on. */
export interface ConsumptionProfile {
  /** kWh a year in each band, scaled to 365 days when the data cover less. */
  kwh: Record<Band, number>;
  /** Days of the span with grid data, and the span's end. */
  days: number;
  to: UnixSeconds;
}

const YEAR = 365 * 86_400;

/**
 * The grid import of the 365 days up to `to`, corrected like everywhere else, by band. With less than
 * a year of quarters the total is scaled up to a year (the season mix is then only approximate);
 * null with less than 30 days.
 */
export function consumptionProfile(db: Db, to: UnixSeconds, correction?: GridCorrection): ConsumptionProfile | null {
  const kwh: Record<Band, number> = { F1: 0, F2: 0, F3: 0 };
  let quarters = 0;
  for (const row of solarRows(db, to - YEAR, to, correction)) {
    if (row.importWh === null) continue;
    kwh[timeBand(row.ts)] += row.importWh / 1000;
    quarters++;
  }
  const days = quarters / 96;
  if (days < 30) return null;
  const scale = Math.max(1, 365 / days);
  for (const b of BANDS) kwh[b] *= scale;
  return { kwh, days, to };
}

export const totalKwh = (p: ConsumptionProfile): number => p.kwh.F1 + p.kwh.F2 + p.kwh.F3;
