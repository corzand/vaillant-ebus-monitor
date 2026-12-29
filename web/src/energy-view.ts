/**
 * "Energia e spesa": the parts of the house, the span a bar opens, the path back up, the section's
 * sub-views. Pure, in the browser's local time (the home's): the tests import this file directly.
 */

export type Bucket = 'quarter' | 'hour' | 'day' | 'month';
export type Span = { from: number; to: number };

/** Energy (kWh) or cost (euro) of each part of the house, as the server sums them (src/analytics/house.ts). */
export interface Parts {
  heating: number;
  hotWater: number;
  radiator: number;
  cars: Record<string, number>;
  rest: number;
}

export interface Part {
  id: string;
  label: string;
  /** CSS variable of its colour. */
  color: string;
  /** Where the part is looked at more closely; null: nowhere. */
  href: string | null;
  value(p: Parts): number;
}

const CAR_COLORS = ['--ev1', '--ev2', '--ev3'];

/** The parts, from the bottom of a stacked bar to its top: heat pumps, electric radiator, cars, rest. */
export function partsOf(cars: readonly string[], waterHeater: boolean, radiator: boolean): Part[] {
  return [
    { id: 'heating', label: 'Riscaldamento (aroTHERM)', color: '--hp', href: '#/riscaldamento', value: (p: Parts) => p.heating },
    ...(waterHeater ? [{ id: 'hotWater', label: 'Acqua calda (aroSTOR)', color: '--dhw', href: '#/acqua-calda', value: (p: Parts) => p.hotWater }] : []),
    ...(radiator ? [{ id: 'radiator', label: 'Termosifone elettrico', color: '--radiator', href: '#/riscaldamento', value: (p: Parts) => p.radiator }] : []),
    ...cars.map((car, i) => ({
      id: `car:${car}`,
      label: `Ricariche ${car}`,
      color: CAR_COLORS[i % CAR_COLORS.length]!,
      href: `#/energia/ricariche?auto=${encodeURIComponent(car)}`,
      value: (p: Parts) => p.cars[car] ?? 0,
    })),
    { id: 'rest', label: 'Resto della casa', color: '--rest', href: null, value: (p: Parts) => p.rest },
  ];
}

/**
 * How much of a part's energy came from the grid, 0–1; null when it used none. Never above 1: in a
 * quarter when the grid also charges the batteries, the parts get more grid energy than they used.
 */
export const gridShare = (gridKwh: number, kwh: number): number | null => (kwh > 0 ? Math.min(1, gridKwh / kwh) : null);

/** The span of a bar: from its start to the start of the next, in local time for days and months. */
export function barSpan(ts: number, bucket: Bucket): Span {
  if (bucket === 'quarter') return { from: ts, to: ts + 900 };
  if (bucket === 'hour') return { from: ts, to: ts + 3600 };
  const d = new Date(ts * 1000);
  if (bucket === 'day') d.setDate(d.getDate() + 1);
  else d.setMonth(d.getMonth() + 1);
  return { from: ts, to: Math.floor(d.getTime() / 1000) };
}

/** The bar below a bucket, when tapping a bar opens its span. */
export const finer: Record<Bucket, Bucket | null> = { month: 'day', day: 'hour', hour: 'quarter', quarter: null };

const monthName = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric' });
const dayName = new Intl.DateTimeFormat('it-IT', { weekday: 'short', day: 'numeric', month: 'long' });
const hourName = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });

/** Name of a bar, for its label and for the path. */
export function barName(ts: number, bucket: Bucket): string {
  const d = new Date(ts * 1000);
  if (bucket === 'month') return monthName.format(d);
  if (bucket === 'day') return dayName.format(d);
  const day = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' }).format(d);
  return `${day}, ${hourName.format(d)}`;
}

const sec = (d: Date) => Math.floor(d.getTime() / 1000);

/**
 * The path from the season down to the span on screen: the month, the day and the hour that hold
 * it, each one a span to go back to. The last step is the span itself, unless it is one of them.
 */
export function crumbs(span: Span, seasonFrom: number): { label: string; span: Span | 'season' }[] {
  const out: { label: string; span: Span | 'season' }[] = [{ label: 'Stagione', span: 'season' }];
  const start = new Date(span.from * 1000);
  const month = new Date(start.getFullYear(), start.getMonth(), 1);
  const monthEnd = new Date(start.getFullYear(), start.getMonth() + 1, 1);
  if (span.from < seasonFrom || span.to > sec(monthEnd) || (span.from === sec(month) && span.to === sec(monthEnd))) {
    if (span.from === sec(month) && span.to === sec(monthEnd)) out.push({ label: monthName.format(month), span });
    return out;
  }
  out.push({ label: monthName.format(month), span: { from: sec(month), to: sec(monthEnd) } });
  const day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const dayEnd = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  if (span.to > sec(dayEnd)) return out;
  out.push({ label: dayName.format(day), span: { from: sec(day), to: sec(dayEnd) } });
  if (span.from === sec(day) && span.to === sec(dayEnd)) return out;
  const hour = Math.floor(span.from / 3600) * 3600;
  if (span.to <= hour + 3600) out.push({ label: `ore ${hourName.format(new Date(hour * 1000))}`, span: { from: hour, to: hour + 3600 } });
  return out;
}

/** The section's sub-view and its parameters, from the address hash (`#/energia/ricariche?auto=…`). */
export function energyView(hash: string): { view: 'main' | 'charging' | 'offers'; car: string | null } {
  const [path, query] = hash.replace(/^#/, '').split('?') as [string, string | undefined];
  const sub = path.split('/').filter(Boolean)[1] ?? '';
  const car = new URLSearchParams(query ?? '').get('auto');
  return { view: sub === 'ricariche' ? 'charging' : sub === 'offerte' ? 'offers' : 'main', car };
}

/** A round top for an axis: 1, 2 or 5 times a power of ten, at least the largest value. */
export function niceMax(max: number): number {
  if (!(max > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 5, 10].map((m) => m * p).find((v) => v >= max) ?? 10 * p);
}

/**
 * Round ticks from 0 to a `niceMax` top (1, 2, 5 or 10 × a power of ten), 4 or 5 steps, and the
 * decimals their labels need: 5 gives 0, 1, 2, 3, 4, 5, not 1.25 and 3.75.
 */
export function niceTicks(top: number): { ticks: number[]; digits: number } {
  const p = 10 ** Math.floor(Math.log10(top) + 1e-9);
  const m = Math.round(top / p);
  const step = (m === 2 ? 0.5 : m === 5 ? 1 : m === 10 ? 2 : 0.2) * p;
  const n = Math.round(top / step);
  return { ticks: Array.from({ length: n + 1 }, (_, i) => i * step), digits: Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)) };
}

/**
 * Quarter and hour bars are drawn in average power (kW): a quarter's kWh are a quarter of the power
 * (a car charging at 3.6 kW makes 0.9 kWh bars), which reads wrong. Days and months stay in kWh.
 */
export function asPower(bucket: Bucket): boolean {
  return bucket === 'quarter' || bucket === 'hour';
}

/** A bar's kWh as the average kW over its quarters with data. */
export function averageKw(kwh: number, quarters: number): number {
  return quarters > 0 ? (kwh * 4) / quarters : 0;
}

const BUCKET_NAME: Record<Bucket, string> = { quarter: "quarto d'ora", hour: 'ora', day: 'giorno', month: 'mese' };

/** What the bars' axis measures. */
export function axisLabel(bucket: Bucket, eur: boolean): string {
  if (eur) return `€ per ${BUCKET_NAME[bucket]}`;
  if (bucket === 'quarter') return "kWh all'ora (kW), media di ogni quarto d'ora";
  return asPower(bucket) ? "kWh all'ora (kW)" : `kWh per ${BUCKET_NAME[bucket]}`;
}
