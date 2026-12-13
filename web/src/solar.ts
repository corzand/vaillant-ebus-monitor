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
  /** Car charging recognised in the quarter; null = none. */
  ev: { car: string; certainty: string; session: number; wh: number } | null;
  /** With a tariff: what the quarter's grid import cost, VAT included (null before the tariff or without data). */
  costEur?: number | null;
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

/**
 * A plug's power (W, as `GET /api/dhw` gives it) as kW on the photovoltaic quarters: minute readings
 * averaged (at least 8 in the quarter), quarter averages taken as they are.
 */
export function plugQuarters(series: { ts: readonly number[]; powerW: readonly number[]; resolution: 'raw' | 'quarter' }, quarters: readonly number[]): (number | null)[] {
  if (series.resolution === 'quarter') {
    const byQuarter = new Map(series.ts.map((t, i) => [t, series.powerW[i]! / 1000]));
    return quarters.map((q) => byQuarter.get(q) ?? null);
  }
  return heatPumpQuarters({ ts: [...series.ts], values: series.powerW.map((w) => w / 1000), resolution: 'raw' }, quarters);
}

/** Width of the bars of the house chart: a quarter up to 2 days, an hour up to 10, a day beyond. */
export function bucketSeconds(spanSec: number): number {
  if (spanSec <= 2 * 86_400) return QUARTER;
  if (spanSec <= 10 * 86_400) return 3600;
  return 86_400;
}

/** Start of the bucket holding `ts`: days start at local midnight, hours and quarters on the clock. */
function bucketStart(ts: number, bucketSec: number): number {
  if (bucketSec < 86_400) return Math.floor(ts / bucketSec) * bucketSec;
  const d = new Date(ts * 1000);
  d.setHours(0, 0, 0, 0);
  return d.getTime() / 1000;
}

export interface HouseStack {
  ts: number[];
  /** Average kW over each bucket; the parts add up to the house consumption. */
  heating: number[];
  hotWater: number[];
  /** Each car's charging, by car name. */
  cars: Record<string, number[]>;
  rest: number[];
  pv: (number | null)[];
}

/**
 * The house consumption split into heating heat pump, hot-water heat pump, each car's charging and
 * the rest (household), as average kW per bucket, over the quarters with a complete balance. A
 * missing value counts as 0, so its consumption falls into the rest; the rest never goes below 0
 * (the meters are read at slightly different times).
 */
export function houseStack(
  quarters: readonly number[],
  houseKw: readonly (number | null)[],
  heatingKw: readonly (number | null)[],
  hotWaterKw: readonly (number | null)[],
  pvKw: readonly (number | null)[],
  bucketSec: number,
  carKw: readonly ({ car: string; kw: number } | null)[] = [],
  carNames: readonly string[] = [],
): HouseStack {
  const buckets = new Map<number, { n: number; house: number; heating: number; hotWater: number; cars: Map<string, number>; pv: number; pvN: number }>();
  quarters.forEach((q, i) => {
    const house = houseKw[i];
    if (house === null || house === undefined) return;
    const key = bucketStart(q, bucketSec);
    const b = buckets.get(key) ?? { n: 0, house: 0, heating: 0, hotWater: 0, cars: new Map<string, number>(), pv: 0, pvN: 0 };
    b.n++;
    b.house += house;
    b.heating += heatingKw[i] ?? 0;
    b.hotWater += hotWaterKw[i] ?? 0;
    const ev = carKw[i];
    if (ev) b.cars.set(ev.car, (b.cars.get(ev.car) ?? 0) + ev.kw);
    const pv = pvKw[i];
    if (pv !== null && pv !== undefined) {
      b.pv += pv;
      b.pvN++;
    }
    buckets.set(key, b);
  });
  const ts = [...buckets.keys()].sort((a, b) => a - b);
  const out: HouseStack = { ts, heating: [], hotWater: [], cars: Object.fromEntries(carNames.map((name) => [name, []])), rest: [], pv: [] };
  for (const key of ts) {
    const b = buckets.get(key)!;
    const heating = b.heating / b.n;
    const hotWater = b.hotWater / b.n;
    out.heating.push(heating);
    out.hotWater.push(hotWater);
    let charging = 0;
    for (const name of carNames) {
      const kw = (b.cars.get(name) ?? 0) / b.n;
      out.cars[name]!.push(kw);
      charging += kw;
    }
    out.rest.push(Math.max(0, b.house / b.n - heating - hotWater - charging));
    out.pv.push(b.pvN > 0 ? b.pv / b.pvN : null);
  }
  return out;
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
  /** The same for the water heater (aroSTOR), from its plug, with the quarters measured; null without readings. */
  waterHeater: { kwh: number; houseKwh: number; quarters: number } | null;
  /** Each car's charging: energy, sessions that start in the span, energy whose car is uncertain. */
  cars: Record<string, { kwh: number; sessions: number; uncertainKwh: number }>;
  /** Last known battery state, 0–1. */
  lastSoe: number | null;
}

export function solarTotals(rows: readonly SolarRow[], heatPumpKw: readonly (number | null)[], waterHeaterKw: readonly (number | null)[] = []): SolarTotals {
  const t: SolarTotals = {
    complete: 0,
    loadKwh: 0,
    pvKwh: 0,
    importKwh: 0,
    exportKwh: 0,
    chargeKwh: 0,
    dischargeKwh: 0,
    heatPump: null,
    waterHeater: null,
    cars: {},
    lastSoe: null,
  };
  const sessions = new Map<string, Set<number>>();
  let hpKwh = 0;
  let hpHouse = 0;
  let hpQuarters = 0;
  let whKwh = 0;
  let whHouse = 0;
  let whQuarters = 0;
  rows.forEach((r, i) => {
    if (r.batterySoe !== null) t.lastSoe = r.batterySoe;
    if (r.ev) {
      const car = (t.cars[r.ev.car] ??= { kwh: 0, sessions: 0, uncertainKwh: 0 });
      car.kwh += r.ev.wh / 1000;
      if (r.ev.certainty === 'uncertain') car.uncertainKwh += r.ev.wh / 1000;
      const seen = sessions.get(r.ev.car) ?? new Set<number>();
      if (r.ev.session >= rows[0]!.ts) seen.add(r.ev.session);
      sessions.set(r.ev.car, seen);
    }
    // The server gives loadWh only when all its terms are there.
    if (r.loadWh === null) return;
    t.complete++;
    t.loadKwh += r.loadWh / 1000;
    t.pvKwh += r.pvWh! / 1000;
    t.importKwh += r.importWh! / 1000;
    t.exportKwh += r.exportWh! / 1000;
    t.chargeKwh += r.chargeWh! / 1000;
    t.dischargeKwh += r.dischargeWh! / 1000;
    const wh = waterHeaterKw[i];
    if (wh !== null && wh !== undefined) {
      whQuarters++;
      whKwh += wh / 4;
      whHouse += r.loadWh / 1000;
    }
    const hp = heatPumpKw[i];
    if (hp === null || hp === undefined) return;
    hpQuarters++;
    hpKwh += hp / 4;
    hpHouse += r.loadWh / 1000;
  });
  if (hpQuarters > 0) t.heatPump = { kwh: hpKwh, houseKwh: hpHouse };
  if (whQuarters > 0) t.waterHeater = { kwh: whKwh, houseKwh: whHouse, quarters: whQuarters };
  for (const [car, set] of sessions) t.cars[car]!.sessions = set.size;
  return t;
}
