/**
 * House and photovoltaic figures of the dashboard: pure calculations on the answer of
 * `GET /api/solar` (src/solaredge/sync.ts) and on the heat-pump power series.
 */

export const QUARTER = 900;

/** One quarter of `GET /api/solar`: energies in Wh, battery state 0–1, house consumption derived by the server. */
export interface SolarRow {
  ts: number;
  pvWh: number | null;
  importWh: number | null;
  exportWh: number | null;
  chargeWh: number | null;
  dischargeWh: number | null;
  batteryWh: number | null;
  batterySoe: number | null;
  loadWh: number | null;
}

/** The heat-pump electric power as `/api/series` gives it: minute readings, or hourly averages over two days. */
export interface PowerSeries {
  ts: number[];
  values: (number | null)[];
  resolution: 'raw' | 'hour';
}

/**
 * Heat-pump power (kW) averaged on the photovoltaic quarters. Minute readings are averaged when
 * there are at least 8 in the quarter; an hourly average fills the 4 quarters of its hour.
 */
export function heatPumpQuarters(power: PowerSeries, quarters: readonly number[]): (number | null)[] {
  if (power.resolution === 'hour') {
    const byHour = new Map(power.ts.map((t, i) => [t, power.values[i] ?? null]));
    return quarters.map((q) => byHour.get(Math.floor(q / 3600) * 3600) ?? null);
  }
  const sums = new Map<number, { sum: number; n: number }>();
  power.ts.forEach((t, i) => {
    const v = power.values[i];
    if (v === null || v === undefined) return;
    const q = Math.floor(t / QUARTER) * QUARTER;
    const s = sums.get(q) ?? { sum: 0, n: 0 };
    s.sum += v;
    s.n++;
    sums.set(q, s);
  });
  return quarters.map((q) => {
    const s = sums.get(q);
    return s && s.n >= 8 ? s.sum / s.n : null;
  });
}

/** Average power (kW) of a quarter from its energy (Wh). */
export const quarterKw = (wh: number | null): number | null => (wh === null ? null : (wh * 4) / 1000);

export interface SolarTotals {
  /** Quarters with a complete balance: every total below rests on these. */
  complete: number;
  loadKwh: number;
  pvKwh: number;
  importKwh: number;
  exportKwh: number;
  chargeKwh: number;
  dischargeKwh: number;
  /** Heat-pump energy, and the house consumption of the same quarters (null without heat-pump readings). */
  heatPump: { kwh: number; houseKwh: number } | null;
  /** Last known battery state, 0–1. */
  lastSoe: number | null;
}

export function solarTotals(rows: readonly SolarRow[], heatPumpKw: readonly (number | null)[]): SolarTotals {
  const t: SolarTotals = { complete: 0, loadKwh: 0, pvKwh: 0, importKwh: 0, exportKwh: 0, chargeKwh: 0, dischargeKwh: 0, heatPump: null, lastSoe: null };
  let hpKwh = 0;
  let hpHouse = 0;
  let hpQuarters = 0;
  rows.forEach((r, i) => {
    if (r.batterySoe !== null) t.lastSoe = r.batterySoe;
    // The server gives loadWh only when all its terms are there.
    if (r.loadWh === null) return;
    t.complete++;
    t.loadKwh += r.loadWh / 1000;
    t.pvKwh += r.pvWh! / 1000;
    t.importKwh += r.importWh! / 1000;
    t.exportKwh += r.exportWh! / 1000;
    t.chargeKwh += r.chargeWh! / 1000;
    t.dischargeKwh += r.dischargeWh! / 1000;
    const hp = heatPumpKw[i];
    if (hp === null || hp === undefined) return;
    hpQuarters++;
    hpKwh += hp / 4;
    hpHouse += r.loadWh / 1000;
  });
  if (hpQuarters > 0) t.heatPump = { kwh: hpKwh, houseKwh: hpHouse };
  return t;
}
