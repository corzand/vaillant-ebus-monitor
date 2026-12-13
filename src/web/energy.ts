import { autoBucket, chargingSessions, houseBars, houseTotals, quarterAveragesOf, type Bucket, type HouseQuarter } from '../analytics/house.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import type { GridCorrection } from '../solaredge/grid.ts';
import { solarRows } from '../solaredge/sync.ts';
import type { Db } from '../store/db.ts';
import { seriesHourly, seriesRaw } from '../store/queries.ts';
import type { TariffProvider } from '../tariff/arera.ts';
import { periodCost, type PeriodCost } from '../tariff/tariff.ts';
import { DHW_DEVICE, plugRows } from '../tuya/reader.ts';
import { quarterAverages } from '../tuya/summary.ts';

/**
 * The house and its parts over a span, for the dashboard: the photovoltaic quarters (SolarEdge,
 * corrected), the heat pump's power (bus), the water heater's (plug), the cars' charging and the
 * grid cost, summed on the server so that a year is a few kB instead of 35 000 quarters.
 */

/** Up to this span the heat pump and the water heater come from minute readings, beyond from hourly (quarter) averages. */
const MINUTE_SPAN_SEC = 2 * 24 * 3600;

export interface EnergyDeps {
  db: Db;
  gridCorrection?: GridCorrection;
  tariff?: TariffProvider;
  /** The water heater's plug is read (its readings are in the database). */
  waterHeater: boolean;
}

/** The quarters of [from, to) with everything known of them, and the period's bill (null without a tariff). */
export function houseQuarters(deps: EnergyDeps, from: UnixSeconds, to: UnixSeconds): { quarters: HouseQuarter[]; cost: (PeriodCost & { regulatedUntil: string | null }) | null } {
  const rows = solarRows(deps.db, from, to, deps.gridCorrection);
  const ts = rows.map((r) => r.ts);
  const minutes = to - from <= MINUTE_SPAN_SEC;

  let heating: (number | null)[] = ts.map(() => null);
  try {
    const series = minutes ? { ...seriesRaw(deps.db, 'process', ['electricPower'], from, to), resolution: 'raw' as const } : { ...seriesHourly(deps.db, ['electricPower'], from, to), resolution: 'hour' as const };
    heating = quarterAveragesOf({ ts: series.ts, values: series.values['electricPower'] ?? [], resolution: series.resolution }, ts);
  } catch {
    // No heat-pump readings at all (e.g. no column yet): the heating part stays unknown.
  }

  let hotWater: (number | null)[] | null = null;
  if (deps.waterHeater) {
    const plug = plugRows(deps.db, DHW_DEVICE, from, to);
    if (minutes) {
      hotWater = quarterAveragesOf({ ts: plug.map((p) => p.ts), values: plug.map((p) => p.powerW / 1000), resolution: 'raw' }, ts);
    } else {
      const avg = quarterAverages(plug);
      const byQuarter = new Map(avg.ts.map((q, i) => [q, avg.avgW[i]! / 1000]));
      hotWater = ts.map((q) => byQuarter.get(q) ?? null);
    }
  }

  const billed = deps.tariff ? periodCost(deps.tariff.current(), rows, from, to) : null;
  const quarters = rows.map((r, i): HouseQuarter => ({
    ts: r.ts,
    loadWh: r.loadWh,
    pvWh: r.pvWh,
    importWh: r.importWh,
    exportWh: r.exportWh,
    chargeWh: r.chargeWh,
    dischargeWh: r.dischargeWh,
    batterySoe: r.batterySoe,
    heatingKw: heating[i] ?? null,
    hotWaterKw: hotWater ? (hotWater[i] ?? null) : null,
    ev: r.ev,
    costEur: billed ? (billed.perQuarter[i] ?? null) : null,
  }));
  return { quarters, cost: billed ? { ...billed.summary, regulatedUntil: deps.tariff!.regulatedUntil() } : null };
}

/** `GET /api/energy`: bars of the span (the bucket chosen by its length unless given), totals, bill. */
export function energyAnswer(deps: EnergyDeps, from: UnixSeconds, to: UnixSeconds, now: UnixSeconds, cars: readonly string[], bucket?: Bucket) {
  const { quarters, cost } = houseQuarters(deps, from, to);
  const chosen = bucket ?? autoBucket(Math.min(to, now) - from);
  // SolarEdge is about 2 hours late: a comparison is cut at the same distance from its start.
  const last = quarters.findLast((q) => q.loadWh !== null);
  return {
    bucket: chosen,
    /** End of the last quarter with a complete balance; null without any. */
    until: last ? last.ts + 900 : null,
    waterHeater: deps.waterHeater,
    bars: houseBars(quarters, chosen, cars),
    totals: houseTotals(quarters, cars, from),
    cost,
  };
}

/** `GET /api/charging`: the charging sessions of the span, most recent first. */
export function chargingAnswer(deps: EnergyDeps, from: UnixSeconds, to: UnixSeconds) {
  return { sessions: chargingSessions(houseQuarters(deps, from, to).quarters) };
}
