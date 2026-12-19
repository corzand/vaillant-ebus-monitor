/**
 * Electric-car charging recognised in the house consumption (photovoltaic quarters), after taking
 * away what is measured directly (the heating heat pump from the bus, the water heater from its
 * plug). A charge is a step at a car's power held flat for at least an hour, or 30–45 minutes
 * perfectly flat; two charges with a single quarter under the cars between them are one. Each full
 * quarter counts the car's level and what is above it (oven, washer) stays with the house. Each
 * session gets the most likely car, by its energy first: a car cannot take more than its battery,
 * and among the cars that can, the one with the smallest battery fills up most often. The power
 * decides only between cars the energy cannot tell apart: at quarter-hour resolution the plateau
 * moves with whatever else runs, so close powers overlap.
 * Pure: no I/O.
 */
import { HOME_TIME_ZONE, timeZoneOffsetSec } from './time.ts';
import type { UnixSeconds } from './types.ts';

export const QUARTER = 900;

export interface Car {
  name: string;
  /** Charging power, kW. */
  kw: number;
  /** Most energy one session draws from the house, kWh: the usable battery plus the charging losses (10–15 %); unset = no limit. */
  maxKwh?: number;
}

/**
 * Heating bands of a winter without heat-pump readings: the heat pump then ran in bands at up to
 * `heatPumpKw`, so a run inside a band is the heat pump unless it looks like a car.
 */
export interface HeatingBands {
  /** Minutes of the local day, [from, to). */
  weekday: readonly (readonly [number, number])[];
  weekend: readonly (readonly [number, number])[];
  /** The band rules apply to the quarters before this instant. */
  until: UnixSeconds;
  /** What the heat pump draws in a band at most, over the background, kW. */
  heatPumpKw: number;
}

export interface ChargingConfig {
  cars: readonly Car[];
  bands?: HeatingBands;
  timeZone?: string;
}

/** The house without the measured loads, average kW over the quarter starting at `ts`. */
export interface HouseQuarter {
  ts: UnixSeconds;
  kw: number;
}

/**
 * sure: only this car can take the energy; likely: the smallest battery that can, or the closest
 * power; uncertain: close to that battery's limit, or a power in between.
 */
export type Certainty = 'sure' | 'likely' | 'uncertain';

export interface ChargingSession {
  start: UnixSeconds;
  end: UnixSeconds;
  car: string;
  certainty: Certainty;
  /** Plateau over the house background, kW. */
  levelKw: number;
  /** The car's power as estimated from the plateau and the steps at the start and at the end, kW. */
  carKw: number;
  kwh: number;
  /** The car's average power in each quarter of the session, kW. */
  quarters: { ts: UnixSeconds; kw: number }[];
}

/** A long run: at least an hour above the run threshold. */
const MIN_RUN_Q = 4;
/** A short run (30–45 min) counts only if this flat and at a car's level. */
const SHORT_RUN_Q = 2;
const SHORT_FLAT_KW = 0.35;
/** The background is read in the 3 hours before and after a run. */
const AROUND_Q = 12;
const BACKGROUND_MIN_KW = 0.15;
const BACKGROUND_MAX_KW = 0.6;
const BACKGROUND_DEFAULT_KW = 0.3;
/** Inside a band, a car on top of the heat pump: at least this much above the heat pump, for 45 minutes. */
const OVER_HEAT_PUMP_KW = 1.5;
const OVER_HEAT_PUMP_Q = 3;
/** A session within the battery limit plus this margin still fits that car (the limit is approximate). */
const LIMIT_MARGIN = 1.1;
/** Above this share of the smallest battery the session could also be a partial charge of a bigger car. */
const NEAR_LIMIT = 0.9;

/** Thresholds from the cars' power: a run starts 0.4 kW under the weakest car, a level spans the cars ±. */
function thresholds(cars: readonly Car[]) {
  const min = Math.min(...cars.map((c) => c.kw));
  const max = Math.max(...cars.map((c) => c.kw));
  return { runKw: min - 0.4, floorMinKw: min - 0.5, levelMinKw: min - 0.2, levelMaxKw: max + 0.1 };
}

/** Element at the given fraction of a sorted copy (lower index, as numpy's 'lower'). */
function quantile(values: readonly number[], q: number): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(q * (s.length - 1))]!;
}

const median = (values: readonly number[]) => quantile(values, 0.5);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

function inBand(ts: UnixSeconds, bands: HeatingBands | undefined, timeZone: string): boolean {
  if (!bands || ts >= bands.until) return false;
  const local = new Date((ts + timeZoneOffsetSec(ts, timeZone)) * 1000);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const day = local.getUTCDay();
  const list = day === 0 || day === 6 ? bands.weekend : bands.weekday;
  return list.some(([from, to]) => minute >= from && minute < to);
}

/** Contiguous quarters at or above `runKw`, at least SHORT_RUN_Q long. */
function runsOf(ts: readonly UnixSeconds[], P: ReadonlyMap<UnixSeconds, number>, runKw: number): UnixSeconds[][] {
  const runs: UnixSeconds[][] = [];
  let cur: UnixSeconds[] = [];
  for (const t of ts) {
    const high = P.get(t)! >= runKw;
    if (high && (cur.length === 0 || t - cur.at(-1)! === QUARTER)) cur.push(t);
    else {
      if (cur.length >= SHORT_RUN_Q) runs.push(cur);
      cur = high ? [t] : [];
    }
  }
  if (cur.length >= SHORT_RUN_Q) runs.push(cur);
  return runs;
}

/** The most likely car for a plateau and an energy. */
export function classify(carKw: number, kwh: number, cars: readonly Car[]): { car: string; certainty: Certainty } {
  const limit = (c: Car) => c.maxKwh ?? Infinity;
  if (cars.length === 1) return { car: cars[0]!.name, certainty: 'sure' };
  const fits = cars.filter((c) => kwh <= limit(c) * LIMIT_MARGIN);
  if (fits.length === 0) return { car: [...cars].sort((a, b) => limit(b) - limit(a))[0]!.name, certainty: 'uncertain' };
  if (fits.length === 1) return { car: fits[0]!.name, certainty: 'sure' };
  // Several cars can take it: the smallest battery fills up most often, in sessions like this one.
  const smallest = Math.min(...fits.map(limit));
  const candidates = fits.filter((c) => limit(c) === smallest);
  if (candidates.length === 1) {
    return { car: candidates[0]!.name, certainty: kwh <= smallest * NEAR_LIMIT ? 'likely' : 'uncertain' };
  }
  // Same battery (or none known): the closest power.
  const byDistance = [...candidates].sort((a, b) => Math.abs(carKw - a.kw) - Math.abs(carKw - b.kw));
  const nearest = byDistance[0]!;
  const gap = Math.abs(byDistance[1]!.kw - nearest.kw);
  return { car: nearest.name, certainty: Math.abs(carKw - nearest.kw) <= gap / 3 ? 'likely' : 'uncertain' };
}

export function detectCharging(input: readonly HouseQuarter[], config: ChargingConfig): ChargingSession[] {
  const { cars, bands } = config;
  if (cars.length === 0) return [];
  const timeZone = config.timeZone ?? HOME_TIME_ZONE;
  const th = thresholds(cars);
  const sorted = [...input].sort((a, b) => a.ts - b.ts);
  const P = new Map(sorted.map((q) => [q.ts, q.kw]));
  const band = (t: UnixSeconds) => inBand(t, bands, timeZone);
  const found: Found[] = [];

  for (const run of runsOf(sorted.map((q) => q.ts), P, th.runKw)) {
    const first = run[0]!;
    const last = run.at(-1)!;
    const around: number[] = [];
    for (let k = 1; k <= AROUND_Q; k++) {
      for (const t of [first - k * QUARTER, last + k * QUARTER]) {
        const v = P.get(t);
        if (v !== undefined && v < th.runKw) around.push(v);
      }
    }
    const base = clamp(around.length > 0 ? quantile(around, 0.2) : BACKGROUND_DEFAULT_KW, BACKGROUND_MIN_KW, BACKGROUND_MAX_KW);
    const over = (t: UnixSeconds) => P.get(t)! - base;
    let ref = run.filter((t) => !band(t));

    if (run.length < MIN_RUN_Q) {
      const v = run.map(over);
      if (ref.length < run.length || Math.max(...v) - Math.min(...v) > SHORT_FLAT_KW || Math.min(...v) < th.levelMinKw) continue;
      ref = run;
    } else if (ref.length < MIN_RUN_Q) {
      const ev = inBandCar(run, over, cars, bands!);
      if (ev.size > 0) found.push({ first, last, ev, plateau: [...ev.values()], full: fullOf(ev) });
      continue;
    }

    const floor = quantile(ref.map(over), 0.2);
    if (floor < th.floorMinKw) continue;
    const level = clamp(floor, th.levelMinKw, th.levelMaxKw);
    const onPlateau = (t: UnixSeconds) => over(t) >= 0.9 * level;
    // Band quarters count only when a continuous car plateau joins them to the part outside the bands.
    const inRun = new Set(run);
    const keep = new Set(ref);
    for (const t of ref) {
      for (const step of [QUARTER, -QUARTER]) {
        let u = t + step;
        while (inRun.has(u) && !keep.has(u) && onPlateau(u)) {
          keep.add(u);
          u += step;
        }
      }
    }
    const kept = [...keep].sort((a, b) => a - b);
    // One partial quarter at each end: the car starts or stops inside it.
    const edges = [kept[0]! - QUARTER, kept.at(-1)! + QUARTER];
    const ev = new Map<UnixSeconds, number>();
    const full: number[] = [];
    for (const t of [edges[0]!, ...kept, edges[1]!]) {
      const v = P.get(t);
      if (v === undefined) continue;
      const edge = t === edges[0] || t === edges[1];
      if (edge && (band(t) || v >= th.runKw)) continue;
      const x = v - base;
      if (x >= level) full.push(x);
      const kw = x >= level ? level : Math.max(0, x);
      if (kw > 0) ev.set(t, kw);
    }
    if (ev.size > 0) found.push({ first, last, ev, plateau: full.length > 0 ? full : [level], full: fullOf(ev) });
  }
  return joinDips(found, P).map((f) => {
    const s = describe(f, P);
    return { ...s, ...classify(s.carKw, s.kwh, cars) };
  });
}

/**
 * A charge inside a heating band: either the car with the heat pump (more than the heat pump can
 * draw, for at least 45 minutes: the car is what exceeds it, up to the strongest car), or a car
 * stronger than the heat pump alone: at least an hour flat at its level, without defrost dips.
 */
function inBandCar(run: readonly UnixSeconds[], over: (t: UnixSeconds) => number, cars: readonly Car[], bands: HeatingBands): Map<UnixSeconds, number> {
  const ev = new Map<UnixSeconds, number>();
  const maxKw = Math.max(...cars.map((c) => c.kw));
  if (run.filter((t) => over(t) >= bands.heatPumpKw + OVER_HEAT_PUMP_KW).length >= OVER_HEAT_PUMP_Q) {
    for (const t of run) {
      const kw = Math.min(maxKw, Math.max(0, over(t) - bands.heatPumpKw));
      if (kw > 0) ev.set(t, kw);
    }
    return ev;
  }
  for (const car of cars.filter((c) => c.kw > bands.heatPumpKw)) {
    const fitsCar = (x: number) => x >= car.kw - 0.25 && x <= car.kw + 0.3;
    let best: UnixSeconds[] = [];
    let cur: UnixSeconds[] = [];
    for (const t of run) {
      const x = over(t);
      if (fitsCar(x) && (cur.length === 0 || Math.abs(x - over(cur[0]!)) <= 0.3)) cur.push(t);
      else {
        if (cur.length > best.length) best = cur;
        cur = fitsCar(x) ? [t] : [];
      }
    }
    if (cur.length > best.length) best = cur;
    if (best.length >= MIN_RUN_Q) {
      const level = median(best.map(over));
      for (const t of best) ev.set(t, level);
      return ev;
    }
  }
  return ev;
}

interface Found {
  /** The run the session was found in, first and last quarter. */
  first: UnixSeconds;
  last: UnixSeconds;
  ev: Map<UnixSeconds, number>;
  /** Over the background, in the quarters where the car was on for the whole quarter. */
  plateau: number[];
  /** The quarters where the car was on throughout: the steps are measured at the first and the last. */
  full: UnixSeconds[];
}

/** The quarters at the session's top power, in order. */
function fullOf(ev: ReadonlyMap<UnixSeconds, number>): UnixSeconds[] {
  const top = Math.max(...ev.values());
  return [...ev.entries()].filter(([, kw]) => kw >= top - 1e-9).map(([ts]) => ts).sort((a, b) => a - b);
}

/**
 * Sessions whose runs have a single quarter under the run threshold between them are one charge:
 * a car does not pause for a quarter, but SolarEdge sometimes puts part of a quarter's energy in
 * the one before (when the battery switches) and the plateau sinks for a quarter. Each part was
 * recognised on its own, with its own background and level; that quarter is the end of the one and
 * the start of the other, and counts once.
 */
function joinDips(found: readonly Found[], P: ReadonlyMap<UnixSeconds, number>): Found[] {
  const joined: Found[] = [];
  for (const f of found) {
    const prev = joined.at(-1);
    if (!prev || f.first !== prev.last + 2 * QUARTER || !P.has(prev.last + QUARTER)) {
      joined.push(f);
      continue;
    }
    const ev = new Map(prev.ev);
    for (const [ts, kw] of f.ev) ev.set(ts, Math.max(ev.get(ts) ?? 0, kw));
    joined[joined.length - 1] = { first: prev.first, last: f.last, ev, plateau: [...prev.plateau, ...f.plateau], full: [...prev.full, ...f.full] };
  }
  return joined;
}

type Unassigned = Omit<ChargingSession, 'car' | 'certainty'>;

/**
 * The car's power: the median of the plateau and of the steps where it switches on and off. The
 * plateau grows with whatever else runs (cooling, cooking) and a step with whatever switches at the
 * same time; two of the three are rarely wrong together.
 */
function describe(f: Found, P: ReadonlyMap<UnixSeconds, number>): Unassigned {
  const quarters = [...f.ev.entries()].sort((a, b) => a[0] - b[0]).map(([ts, kw]) => ({ ts, kw }));
  const { full } = f;
  const levelKw = median(f.plateau);
  const values = [levelKw];
  // The quarter before the first full one is the partial one: the step is measured across both.
  const step = (inside: UnixSeconds, outside: UnixSeconds) => {
    const a = P.get(inside);
    const b = P.get(outside);
    if (a !== undefined && b !== undefined) values.push(a - b);
  };
  step(full[0]!, full[0]! - 2 * QUARTER);
  step(full.at(-1)!, full.at(-1)! + 2 * QUARTER);
  values.sort((a, b) => a - b);
  const carKw = values.length === 3 ? values[1]! : values[0]!;
  return {
    start: quarters[0]!.ts,
    end: quarters.at(-1)!.ts + QUARTER,
    levelKw,
    carKw,
    kwh: quarters.reduce((s, q) => s + q.kw / 4, 0),
    quarters,
  };
}
