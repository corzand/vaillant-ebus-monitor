import { HOME_TIME_ZONE, localDate, localToUtc } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { BANDS, timeBand, type Band } from './bands.ts';

/**
 * The household electricity tariff (Italian domestic bill): what the grid import costs, quarter by
 * quarter, and what the export is worth. Every price is a schedule: a value that changes at local
 * dates, because the supplier's price changes when the contract does and the regulated charges
 * (dispatching, transport, system charges) every quarter or year. Prices are before VAT, per kWh
 * read by the meter (network losses included, as in the offers), per year or per kW and year.
 */

/** A price from a local date on: one value, or one per band (F1, F2, F3). */
export interface Step {
  from: UnixSeconds;
  values: readonly [number, number, number];
}
export type Schedule = readonly Step[];

/** Charges per kWh taken from the grid, as the bill groups them. */
export const KWH_CHARGES = ['energy', 'dispatch', 'network', 'system', 'excise'] as const;
export type KwhCharge = (typeof KWH_CHARGES)[number];
/** Charges per year, whatever the consumption: the supplier's, the transport's and (non-residents) the system's. */
export const YEAR_CHARGES = ['supplyFixed', 'networkFixed', 'systemFixed'] as const;
export type YearCharge = (typeof YEAR_CHARGES)[number];

export interface Tariff {
  /** First instant with a price for the energy: nothing is costed before it. */
  start: UnixSeconds;
  kwh: Record<KwhCharge, Schedule>;
  year: Record<YearCharge, Schedule>;
  /** Transport charge per kW of contracted power and year, and the contracted power (kW). */
  powerEurPerKwYear: Schedule;
  powerKw: Schedule;
  /** VAT rate on everything the supplier bills (0.10 for homes). */
  vat: Schedule;
  /** What a kWh sent to the grid is worth (no VAT); unset = not valued. */
  export?: Schedule;
}

/** Amounts of the bill's items, in euro before VAT, and the VAT on them. */
export type Items = Record<KwhCharge | YearCharge | 'networkPower' | 'vat', number>;

const BAND_INDEX: Record<Band, number> = { F1: 0, F2: 1, F3: 2 };

export const emptyItems = (): Items => ({
  energy: 0,
  dispatch: 0,
  network: 0,
  system: 0,
  excise: 0,
  supplyFixed: 0,
  networkFixed: 0,
  systemFixed: 0,
  networkPower: 0,
  vat: 0,
});

/** Value in force at `ts` for `band`; null before the schedule starts. An empty schedule is 0. */
export function valueAt(schedule: Schedule, ts: UnixSeconds, band: Band = 'F1'): number | null {
  if (schedule.length === 0) return 0;
  let found: Step | undefined;
  for (const step of schedule) {
    if (step.from > ts) break;
    found = step;
  }
  return found ? found.values[BAND_INDEX[band]]! : null;
}

/** Same, for a schedule that covers `ts` (checked when the tariff is read). */
const at = (schedule: Schedule, ts: UnixSeconds, band: Band = 'F1'): number => valueAt(schedule, ts, band) ?? 0;

/**
 * Reads a schedule: `value` (always) or `YYYY-MM-DD:value`, comma separated in date order; a value is
 * one number or three for the bands, `F1/F2/F3`. Dates are local midnights.
 */
export function parseSchedule(name: string, raw: string, opts: { bands?: boolean } = {}): Schedule {
  const steps: Step[] = [];
  for (const item of raw.split(',').map((s) => s.trim())) {
    const m = /^(?:(\d{4})-(\d{2})-(\d{2}):)?([^:]+)$/.exec(item);
    const parts = m ? m[4]!.split('/').map((s) => Number(s.trim())) : [];
    if (!m || !(parts.length === 1 || (opts.bands && parts.length === 3)) || parts.some((v) => !Number.isFinite(v))) {
      throw new Error(`${name}: expected [YYYY-MM-DD:]${opts.bands ? 'value or F1/F2/F3' : 'value'},..., got "${item}"`);
    }
    const from = m[1] ? localToUtc(Number(m[1]), Number(m[2]), Number(m[3]), 0, HOME_TIME_ZONE) : -Infinity;
    if (m[1] && localDate(from) !== `${m[1]}-${m[2]}-${m[3]}`) throw new Error(`${name}: no such date "${item}"`);
    const previous = steps.at(-1);
    if (previous && !(from > previous.from)) throw new Error(`${name}: dates must be in increasing order, and only the first can be left out`);
    steps.push({ from, values: parts.length === 3 ? (parts as [number, number, number]) : [parts[0]!, parts[0]!, parts[0]!] });
  }
  return steps;
}

/** Per-kWh charges of a quarter's import (kWh) at `ts`, VAT included in `vat`; null before the tariff. */
export function importCost(tariff: Tariff, ts: UnixSeconds, kwh: number): { items: Items; eur: number; band: Band } | null {
  if (ts < tariff.start) return null;
  const band = timeBand(ts);
  const items = emptyItems();
  let net = 0;
  for (const charge of KWH_CHARGES) {
    items[charge] = kwh * at(tariff.kwh[charge], ts, band);
    net += items[charge];
  }
  items.vat = net * at(tariff.vat, ts);
  return { items, eur: net + items.vat, band };
}

/** Euro per kWh imported at `ts` in `band`, every charge and VAT included. */
export function allInPrice(tariff: Tariff, ts: UnixSeconds, band: Band): number {
  const net = KWH_CHARGES.reduce((sum, charge) => sum + at(tariff.kwh[charge], ts, band), 0);
  return net * (1 + at(tariff.vat, ts));
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * Fixed charges of one local day, by item, VAT in `vat`. Bills charge a twelfth of each yearly amount
 * a month, whatever its length: a day gets its month's twelfth over the month's days.
 */
function dayFixed(tariff: Tariff, dayStart: UnixSeconds, year: number, month: number): Items {
  const items = emptyItems();
  const parts = 12 * daysInMonth(year, month);
  for (const charge of YEAR_CHARGES) items[charge] = at(tariff.year[charge], dayStart) / parts;
  items.networkPower = (at(tariff.powerEurPerKwYear, dayStart) * at(tariff.powerKw, dayStart)) / parts;
  const net = YEAR_CHARGES.reduce((sum, c) => sum + items[c], items.networkPower);
  items.vat = net * at(tariff.vat, dayStart);
  return items;
}

/** Fixed charges of a whole local day (VAT included), the day holding `ts`. */
export function fixedPerDay(tariff: Tariff, ts: UnixSeconds): number {
  const [y, m, d] = localDate(ts).split('-').map(Number) as [number, number, number];
  const items = dayFixed(tariff, localToUtc(y, m, d, 0, HOME_TIME_ZONE), y, m);
  return Object.values(items).reduce((a, b) => a + b, 0);
}

/**
 * Fixed charges over [from, to), by item: they accrue with time, day by day, each day's share in
 * proportion to the part of it inside the span (days last 23 or 25 hours when the clocks change).
 * A whole calendar month costs a twelfth of the yearly amounts, as on the bill.
 */
export function fixedCost(tariff: Tariff, from: UnixSeconds, to: UnixSeconds): Items {
  const total = emptyItems();
  const start = Math.max(from, tariff.start);
  if (!(to > start)) return total;
  let [y, m, d] = localDate(start).split('-').map(Number) as [number, number, number];
  let dayStart = localToUtc(y, m, d, 0, HOME_TIME_ZONE);
  while (dayStart < to) {
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    const [ny, nm, nd] = [next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()];
    const dayEnd = localToUtc(ny, nm, nd, 0, HOME_TIME_ZONE);
    const share = (Math.min(to, dayEnd) - Math.max(start, dayStart)) / (dayEnd - dayStart);
    if (share > 0) {
      const day = dayFixed(tariff, dayStart, y, m);
      for (const key of Object.keys(total) as (keyof Items)[]) total[key] += day[key] * share;
    }
    [y, m, d, dayStart] = [ny, nm, nd, dayEnd];
  }
  return total;
}

/** A photovoltaic quarter as the cost needs it: corrected grid energies, Wh. */
export interface GridQuarter {
  ts: UnixSeconds;
  importWh: number | null;
  exportWh: number | null;
}

const QUARTER = 900;

export interface PeriodCost {
  /** First instant the tariff covers (null: always). */
  tariffFrom: UnixSeconds | null;
  /** The span costed: from the later of the period's start and the tariff's, to the end of the last quarter with grid data. */
  from: UnixSeconds | null;
  to: UnixSeconds | null;
  importKwh: number;
  exportKwh: number;
  /** Import and its cost (per-kWh charges, VAT included) in each band. */
  bands: Record<Band, { kwh: number; eur: number }>;
  /** Every item of the bill over the span, euro before VAT, and the VAT. */
  items: Items;
  /** Per-kWh charges, VAT included. */
  variableEur: number;
  /** Fixed and power charges over the span, VAT included. */
  fixedEur: number;
  totalEur: number;
  /** Value of the export; null when the export is not valued. */
  exportEur: number | null;
  /** The latest quarter with grid data, as "now". */
  last: { ts: UnixSeconds; band: Band; importKwh: number; eur: number; exportKwh: number; exportEur: number | null } | null;
  /** Prices in force at the last quarter, VAT included. */
  rates: { eurPerKwh: Record<Band, number>; fixedEurPerDay: number; exportEurPerKwh: Record<Band, number> | null } | null;
}

/**
 * Cost of the grid quarters of [from, to): each quarter's per-kWh cost (null before the tariff or
 * without import data) and the period's totals, with the fixed charges up to the last quarter read.
 */
export function periodCost(tariff: Tariff, quarters: readonly GridQuarter[], from: UnixSeconds, to: UnixSeconds): { perQuarter: (number | null)[]; summary: PeriodCost } {
  const summary: PeriodCost = {
    tariffFrom: Number.isFinite(tariff.start) ? tariff.start : null,
    from: null,
    to: null,
    importKwh: 0,
    exportKwh: 0,
    bands: { F1: { kwh: 0, eur: 0 }, F2: { kwh: 0, eur: 0 }, F3: { kwh: 0, eur: 0 } },
    items: emptyItems(),
    variableEur: 0,
    fixedEur: 0,
    totalEur: 0,
    exportEur: tariff.export ? 0 : null,
    last: null,
    rates: null,
  };
  const perQuarter = quarters.map((q) => {
    if (q.importWh === null) return null;
    const cost = importCost(tariff, q.ts, q.importWh / 1000);
    if (!cost) return null;
    const exportKwh = (q.exportWh ?? 0) / 1000;
    const exportPrice = tariff.export ? valueAt(tariff.export, q.ts, cost.band) : null;
    const exportEur = exportPrice === null ? null : exportKwh * exportPrice;
    summary.importKwh += q.importWh / 1000;
    summary.exportKwh += exportKwh;
    summary.bands[cost.band].kwh += q.importWh / 1000;
    summary.bands[cost.band].eur += cost.eur;
    for (const key of Object.keys(cost.items) as (keyof Items)[]) summary.items[key] += cost.items[key];
    summary.variableEur += cost.eur;
    if (exportEur !== null) summary.exportEur = (summary.exportEur ?? 0) + exportEur;
    if (!summary.last || q.ts > summary.last.ts) {
      summary.last = { ts: q.ts, band: cost.band, importKwh: q.importWh / 1000, eur: cost.eur, exportKwh, exportEur };
    }
    return cost.eur;
  });
  const last = summary.last;
  if (last) {
    summary.from = Math.max(from, tariff.start);
    summary.to = Math.min(to, last.ts + QUARTER);
    const fixed = fixedCost(tariff, summary.from, summary.to);
    for (const key of Object.keys(fixed) as (keyof Items)[]) summary.items[key] += fixed[key];
    summary.fixedEur = Object.values(fixed).reduce((a, b) => a + b, 0);
    summary.totalEur = summary.variableEur + summary.fixedEur;
    const exportSchedule = tariff.export;
    summary.rates = {
      eurPerKwh: Object.fromEntries(BANDS.map((b) => [b, allInPrice(tariff, last.ts, b)])) as Record<Band, number>,
      fixedEurPerDay: fixedPerDay(tariff, last.ts),
      exportEurPerKwh:
        exportSchedule && valueAt(exportSchedule, last.ts) !== null
          ? (Object.fromEntries(BANDS.map((b) => [b, valueAt(exportSchedule, last.ts, b)!])) as Record<Band, number>)
          : null,
    };
  }
  return { perQuarter, summary };
}
