import { HOME_TIME_ZONE, homeOffsetSec, localDate, localToUtc } from './time.ts';
import type { UnixSeconds } from './types.ts';

/**
 * The house consumption split into its parts (heating heat pump, hot-water heat pump, electric
 * radiator, each car's charging, rest) and their cost, quarter by quarter, summed into bars of a quarter, an hour, a day
 * or a month. Pure: the server assembles the quarters (src/web/energy.ts).
 */

const QUARTER = 900;

/** One photovoltaic quarter with what is known of the house's parts in it. */
export interface HouseQuarter {
  ts: UnixSeconds;
  /** Energies of the quarter (Wh), as /api/solar gives them; load is null without a complete balance. */
  loadWh: number | null;
  pvWh: number | null;
  importWh: number | null;
  exportWh: number | null;
  chargeWh: number | null;
  dischargeWh: number | null;
  batterySoe: number | null;
  /** Average power of the measured parts in the quarter (kW); null when not measured. */
  heatingKw: number | null;
  hotWaterKw: number | null;
  radiatorKw: number | null;
  ev: { car: string; wh: number; certainty: string; session: number } | null;
  /** What the quarter's grid import cost (VAT included); null without a tariff or data. */
  costEur: number | null;
}

/** Energy (kWh) or cost (euro) of each part. */
export interface Parts {
  heating: number;
  hotWater: number;
  radiator: number;
  cars: Record<string, number>;
  rest: number;
}

const emptyParts = (cars: readonly string[]): Parts => ({ heating: 0, hotWater: 0, radiator: 0, cars: Object.fromEntries(cars.map((c) => [c, 0])), rest: 0 });

function addParts(to: Parts, from: Parts): void {
  to.heating += from.heating;
  to.hotWater += from.hotWater;
  to.radiator += from.radiator;
  for (const [car, v] of Object.entries(from.cars)) to.cars[car] = (to.cars[car] ?? 0) + v;
  to.rest += from.rest;
}

/**
 * The parts of a quarter with a complete balance, in kWh. A missing measure counts as 0, so its
 * energy falls into the rest; the rest never goes below 0 (the meters are read at slightly
 * different times).
 */
export function quarterParts(q: HouseQuarter): Parts | null {
  if (q.loadWh === null) return null;
  const heating = (q.heatingKw ?? 0) / 4;
  const hotWater = (q.hotWaterKw ?? 0) / 4;
  const radiator = (q.radiatorKw ?? 0) / 4;
  const car = q.ev ? q.ev.wh / 1000 : 0;
  return {
    heating,
    hotWater,
    radiator,
    cars: q.ev ? { [q.ev.car]: car } : {},
    rest: Math.max(0, q.loadWh / 1000 - heating - hotWater - radiator - car),
  };
}

/**
 * An amount of the quarter (grid energy or its cost) split among the parts in proportion to their
 * energy in it: what the grid gave in a quarter is shared by everything running in it, like the
 * photovoltaic and the batteries. When the measured parts add up to more than the house they are
 * scaled down to it; without the house consumption, the amount goes to the rest.
 */
function splitByUse(q: HouseQuarter, amount: number): Parts {
  const houseKwh = q.loadWh === null ? 0 : q.loadWh / 1000;
  if (!(houseKwh > 0)) return { heating: 0, hotWater: 0, radiator: 0, cars: {}, rest: amount };
  const heating = Math.max(0, (q.heatingKw ?? 0) / 4);
  const hotWater = Math.max(0, (q.hotWaterKw ?? 0) / 4);
  const radiator = Math.max(0, (q.radiatorKw ?? 0) / 4);
  const car = q.ev ? Math.max(0, q.ev.wh / 1000) : 0;
  const parts = heating + hotWater + radiator + car;
  const scale = parts > houseKwh ? houseKwh / parts : 1;
  const share = (kwh: number) => (amount * kwh * scale) / houseKwh;
  return {
    heating: share(heating),
    hotWater: share(hotWater),
    radiator: share(radiator),
    cars: q.ev ? { [q.ev.car]: share(car) } : {},
    rest: amount - share(heating) - share(hotWater) - share(radiator) - share(car),
  };
}

/** The cost of the quarter's grid import, split among the parts; null without a tariff or data. */
export const quarterCost = (q: HouseQuarter): Parts | null => (q.costEur === null ? null : splitByUse(q, q.costEur));

/** The quarter's grid import (kWh), split like its cost; null without data. */
export const quarterGrid = (q: HouseQuarter): Parts | null => (q.importWh === null ? null : splitByUse(q, q.importWh / 1000));

export type Bucket = 'quarter' | 'hour' | 'day' | 'month';

/** Bars of a quarter up to 2 days, an hour up to 10, a day up to 3 months, a month beyond. */
export function autoBucket(spanSec: number): Bucket {
  if (spanSec <= 2 * 86_400) return 'quarter';
  if (spanSec <= 10 * 86_400) return 'hour';
  if (spanSec <= 92 * 86_400) return 'day';
  return 'month';
}

/** Start of the bar holding `ts`: quarters and hours on the clock, days and months at local midnight. */
export function bucketStart(ts: UnixSeconds, bucket: Bucket): UnixSeconds {
  if (bucket === 'quarter') return Math.floor(ts / QUARTER) * QUARTER;
  if (bucket === 'hour') return Math.floor(ts / 3600) * 3600;
  const [y, m, d] = localDate(ts).split('-').map(Number) as [number, number, number];
  return localToUtc(y, m, bucket === 'day' ? d : 1, 0, HOME_TIME_ZONE);
}

/** One bar: energies (kWh) of the quarters with a complete balance, and their count. */
export interface HouseBar {
  ts: UnixSeconds;
  /** Quarters with a complete balance (the energies rest on these), and with a production value. */
  quarters: number;
  pvQuarters: number;
  houseKwh: number;
  pvKwh: number;
  importKwh: number;
  exportKwh: number;
  chargeKwh: number;
  dischargeKwh: number;
  /** Average battery state over the bar, 0–1; null without readings. */
  soe: number | null;
  /** The parts (kWh) and their cost (euro, VAT included; null without a tariff). */
  kwh: Parts;
  eur: Parts | null;
}

/** The quarters summed into bars. Quarters without a complete balance count only for the battery and the cost. */
export function houseBars(quarters: readonly HouseQuarter[], bucket: Bucket, cars: readonly string[]): HouseBar[] {
  const bars = new Map<UnixSeconds, HouseBar & { soeSum: number; soeN: number }>();
  // Days and months need the local calendar: worked out once per local day, not for each of a
  // year's 35 000 quarters.
  const starts = new Map<number, UnixSeconds>();
  const startOf = (ts: UnixSeconds): UnixSeconds => {
    if (bucket === 'quarter' || bucket === 'hour') return bucketStart(ts, bucket);
    const day = Math.floor((ts + homeOffsetSec(ts)) / 86_400);
    let start = starts.get(day);
    if (start === undefined) {
      const local = new Date(day * 86_400_000);
      start = localToUtc(local.getUTCFullYear(), local.getUTCMonth() + 1, bucket === 'day' ? local.getUTCDate() : 1, 0, HOME_TIME_ZONE);
      starts.set(day, start);
    }
    return start;
  };
  for (const q of quarters) {
    const key = startOf(q.ts);
    let bar = bars.get(key);
    if (!bar) {
      bar = { ts: key, quarters: 0, pvQuarters: 0, houseKwh: 0, pvKwh: 0, importKwh: 0, exportKwh: 0, chargeKwh: 0, dischargeKwh: 0, soe: null, kwh: emptyParts(cars), eur: null, soeSum: 0, soeN: 0 };
      bars.set(key, bar);
    }
    if (q.batterySoe !== null) {
      bar.soeSum += q.batterySoe;
      bar.soeN++;
    }
    const cost = quarterCost(q);
    if (cost) {
      bar.eur ??= emptyParts(cars);
      addParts(bar.eur, cost);
    }
    const parts = quarterParts(q);
    if (!parts) continue;
    bar.quarters++;
    bar.houseKwh += q.loadWh! / 1000;
    if (q.pvWh !== null) {
      bar.pvKwh += q.pvWh / 1000;
      bar.pvQuarters++;
    }
    bar.importKwh += (q.importWh ?? 0) / 1000;
    bar.exportKwh += (q.exportWh ?? 0) / 1000;
    bar.chargeKwh += (q.chargeWh ?? 0) / 1000;
    bar.dischargeKwh += (q.dischargeWh ?? 0) / 1000;
    addParts(bar.kwh, parts);
  }
  return [...bars.values()]
    .sort((a, b) => a.ts - b.ts)
    .map(({ soeSum, soeN, ...bar }) => ({ ...bar, soe: soeN > 0 ? soeSum / soeN : null }));
}

/** Totals of the span: what the cards of the house and its parts show. */
export interface HouseTotals {
  /** Quarters with a complete balance: every energy below rests on these. */
  complete: number;
  houseKwh: number;
  pvKwh: number;
  importKwh: number;
  exportKwh: number;
  chargeKwh: number;
  dischargeKwh: number;
  /** Heat-pump energy, and the house consumption of the same quarters (null without readings). */
  heatPump: { kwh: number; houseKwh: number } | null;
  /** The same for the water heater, with the quarters measured; null without readings. */
  waterHeater: { kwh: number; houseKwh: number; quarters: number } | null;
  /** Each car: energy, sessions that start in the span, energy whose car is uncertain. */
  cars: Record<string, { kwh: number; sessions: number; uncertainKwh: number }>;
  /** Last known battery state, 0–1. */
  lastSoe: number | null;
  /**
   * Grid energy (kWh) of each part, which adds up to importKwh. It can exceed the part's own energy
   * when the grid also charged the batteries.
   */
  grid: Parts;
  /** The cost of each part (euro, VAT included); null without a tariff. */
  eur: Parts | null;
}

export function houseTotals(quarters: readonly HouseQuarter[], cars: readonly string[], from: UnixSeconds): HouseTotals {
  const t: HouseTotals = { complete: 0, houseKwh: 0, pvKwh: 0, importKwh: 0, exportKwh: 0, chargeKwh: 0, dischargeKwh: 0, heatPump: null, waterHeater: null, cars: {}, lastSoe: null, grid: emptyParts(cars), eur: null };
  const sessions = new Map<string, Set<number>>();
  let hp = { kwh: 0, houseKwh: 0, n: 0 };
  let wh = { kwh: 0, houseKwh: 0, n: 0 };
  for (const q of quarters) {
    if (q.batterySoe !== null) t.lastSoe = q.batterySoe;
    if (q.ev) {
      const car = (t.cars[q.ev.car] ??= { kwh: 0, sessions: 0, uncertainKwh: 0 });
      car.kwh += q.ev.wh / 1000;
      if (q.ev.certainty === 'uncertain') car.uncertainKwh += q.ev.wh / 1000;
      const seen = sessions.get(q.ev.car) ?? new Set<number>();
      if (q.ev.session >= from) seen.add(q.ev.session);
      sessions.set(q.ev.car, seen);
    }
    const cost = quarterCost(q);
    if (cost) {
      t.eur ??= emptyParts(cars);
      addParts(t.eur, cost);
    }
    if (q.loadWh === null) continue;
    t.complete++;
    const house = q.loadWh / 1000;
    t.houseKwh += house;
    t.pvKwh += (q.pvWh ?? 0) / 1000;
    t.importKwh += (q.importWh ?? 0) / 1000;
    const grid = quarterGrid(q);
    if (grid) addParts(t.grid, grid);
    t.exportKwh += (q.exportWh ?? 0) / 1000;
    t.chargeKwh += (q.chargeWh ?? 0) / 1000;
    t.dischargeKwh += (q.dischargeWh ?? 0) / 1000;
    if (q.hotWaterKw !== null) wh = { kwh: wh.kwh + q.hotWaterKw / 4, houseKwh: wh.houseKwh + house, n: wh.n + 1 };
    if (q.heatingKw !== null) hp = { kwh: hp.kwh + q.heatingKw / 4, houseKwh: hp.houseKwh + house, n: hp.n + 1 };
  }
  if (hp.n > 0) t.heatPump = { kwh: hp.kwh, houseKwh: hp.houseKwh };
  if (wh.n > 0) t.waterHeater = { kwh: wh.kwh, houseKwh: wh.houseKwh, quarters: wh.n };
  for (const [car, set] of sessions) t.cars[car]!.sessions = set.size;
  return t;
}

/**
 * Heat-pump power (kW) averaged on the photovoltaic quarters. Minute readings count when there are at
 * least 8 in the quarter; an hourly average fills the 4 quarters of its hour.
 */
export function quarterAveragesOf(series: { ts: readonly number[]; values: readonly (number | null)[]; resolution: 'raw' | 'hour' }, quarters: readonly UnixSeconds[]): (number | null)[] {
  if (series.resolution === 'hour') {
    const byHour = new Map(series.ts.map((t, i) => [t, series.values[i] ?? null]));
    return quarters.map((q) => byHour.get(Math.floor(q / 3600) * 3600) ?? null);
  }
  const sums = new Map<number, { sum: number; n: number }>();
  series.ts.forEach((t, i) => {
    const v = series.values[i];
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

/** One charging session in the span, with its energy and cost. */
export interface ChargingSession {
  car: string;
  certainty: string;
  start: UnixSeconds;
  /** End of its last quarter. */
  end: UnixSeconds;
  kwh: number;
  /** The car's share of the grid cost of its quarters; null without a tariff. */
  eur: number | null;
}

/** The sessions of the quarters, most recent first. A session that started before the span has only its part inside. */
export function chargingSessions(quarters: readonly HouseQuarter[]): ChargingSession[] {
  const byStart = new Map<string, ChargingSession>();
  for (const q of quarters) {
    if (!q.ev) continue;
    const key = `${q.ev.car}|${q.ev.session}`;
    const s = byStart.get(key) ?? { car: q.ev.car, certainty: q.ev.certainty, start: q.ev.session, end: q.ts + QUARTER, kwh: 0, eur: null };
    s.kwh += q.ev.wh / 1000;
    s.end = Math.max(s.end, q.ts + QUARTER);
    const cost = quarterCost(q);
    if (cost) s.eur = (s.eur ?? 0) + (cost.cars[q.ev.car] ?? 0);
    if (q.ev.certainty === 'uncertain') s.certainty = 'uncertain';
    byStart.set(key, s);
  }
  return [...byStart.values()].sort((a, b) => b.start - a.start);
}
