/**
 * Comparisons with another period: which period, and how a figure compares. Pure, without imports:
 * the root tests load it directly. Dates are in the browser's local time.
 */

export type CompareMode = 'none' | 'prev' | 'year';
export type Span = { from: number; to: number };

export const COMPARE_MODES: readonly { id: CompareMode; label: string; short: string }[] = [
  { id: 'none', label: 'Nessuno', short: '' },
  { id: 'prev', label: 'Periodo precedente', short: 'periodo precedente' },
  { id: 'year', label: 'Anno scorso', short: 'anno scorso' },
];

/** The comparison in an address (`cmp=prev` or `cmp=year`); none otherwise. */
export function compareFromQuery(search: string): CompareMode {
  const cmp = new URLSearchParams(search).get('cmp');
  return cmp === 'prev' || cmp === 'year' ? cmp : 'none';
}

/** The same local time one year earlier; 29 February becomes the 28th. */
export function yearBefore(sec: number): number {
  const d = new Date(sec * 1000);
  const year = d.getFullYear() - 1;
  const lastDay = new Date(year, d.getMonth() + 1, 0).getDate();
  return new Date(year, d.getMonth(), Math.min(d.getDate(), lastDay), d.getHours(), d.getMinutes(), d.getSeconds()).getTime() / 1000;
}

/** The period to compare with: as long and just before, or the same dates a year earlier; null for none. */
export function compareSpan(span: Span, mode: CompareMode): Span | null {
  if (mode === 'prev') return { from: span.from - (span.to - span.from), to: span.from };
  if (mode === 'year') return { from: yearBefore(span.from), to: yearBefore(span.to) };
  return null;
}

/**
 * The comparison period cut to the same length as the data of the current one: SolarEdge arrives about
 * 2 hours late, so a period ending now has less data than the one before it.
 */
export function cutToData(cmp: Span, span: Span, until: number | null): Span {
  if (until === null || until >= span.to) return cmp;
  return { from: cmp.from, to: Math.max(cmp.from + 1, cmp.from + (until - span.from)) };
}

/** Which way is better for a figure: less energy and cost, more COP and self-sufficiency. */
export type Better = 'lower' | 'higher' | 'none';

export interface Comparison {
  text: string;
  /** better/worse colour the line; same: within 1 %; none: no judgement or no data. */
  tone: 'better' | 'worse' | 'same' | 'none';
}

/** Below this the change is "the same". */
const SAME = 0.01;

/**
 * "era 140 kWh · −11%". Without the other figure: "nessun dato per il confronto", never a zero. The
 * change in percent only when the other figure is big enough to divide by (`minBase`).
 */
export function comparison(now: number | null, before: number | null, better: Better, format: (v: number) => string, minBase = 1e-6): Comparison {
  if (before === null || !Number.isFinite(before)) return { text: 'nessun dato per il confronto', tone: 'none' };
  const was = `era ${format(before)}`;
  if (now === null || Math.abs(before) < minBase) return { text: was, tone: 'none' };
  const change = (now - before) / Math.abs(before);
  const pct = Math.round(change * 100);
  const text = `${was} · ${pct > 0 ? '+' : pct < 0 ? '−' : '±'}${Math.abs(pct)}%`;
  if (Math.abs(change) < SAME) return { text, tone: 'same' };
  if (better === 'none') return { text, tone: 'none' };
  return { text, tone: (change < 0) === (better === 'lower') ? 'better' : 'worse' };
}

/** Outdoor temperatures more than 2 °C apart: energy is better compared per degree-day. */
export function outdoorWarning(now: number | null, before: number | null): string | null {
  if (now === null || before === null || Math.abs(now - before) <= 2) return null;
  const d = (v: number) => v.toLocaleString('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `L'esterna media era ${d(before)} °C contro ${d(now)} °C: per l'energia conta il confronto dei kWh per grado-giorno.`;
}

export type Bucket = 'quarter' | 'hour' | 'day' | 'month';

/** Position of a bar from the start of its period: bars of two periods are compared position by position. */
export function barSlot(ts: number, start: number, bucket: Bucket): number {
  if (bucket === 'quarter' || bucket === 'hour') {
    const size = bucket === 'quarter' ? 900 : 3600;
    return Math.floor(ts / size) - Math.floor(start / size);
  }
  const a = new Date(start * 1000);
  const b = new Date(ts * 1000);
  if (bucket === 'month') return (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth();
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  return day(b) - day(a);
}

/** For each bar of the period, the value of the bar at the same position in the other period (null: none). */
export function alignBars(bars: readonly { ts: number }[], start: number, other: readonly { ts: number; value: number }[], otherStart: number, bucket: Bucket): (number | null)[] {
  const bySlot = new Map(other.map((o) => [barSlot(o.ts, otherStart, bucket), o.value]));
  return bars.map((b) => bySlot.get(barSlot(b.ts, start, bucket)) ?? null);
}

/** A share (0–1) against the other period, in percentage points: "era 35% · +7 punti". */
export function comparisonPoints(now: number | null, before: number | null, better: Better): Comparison {
  if (before === null || !Number.isFinite(before)) return { text: 'nessun dato per il confronto', tone: 'none' };
  const was = `era ${Math.round(before * 100)}%`;
  if (now === null) return { text: was, tone: 'none' };
  const points = Math.round((now - before) * 100);
  const text = `${was} · ${points > 0 ? '+' : points < 0 ? '−' : '±'}${Math.abs(points)} ${Math.abs(points) === 1 ? 'punto' : 'punti'}`;
  if (points === 0) return { text, tone: 'same' };
  if (better === 'none') return { text, tone: 'none' };
  return { text, tone: (points < 0) === (better === 'lower') ? 'better' : 'worse' };
}

/** Just the change, for a table column: "−11%"; null without a base to compare with. */
export function change(now: number | null, before: number | null, minBase = 1e-6): string | null {
  if (now === null || before === null || Math.abs(before) < minBase) return null;
  const pct = Math.round(((now - before) / Math.abs(before)) * 100);
  return `${pct > 0 ? '+' : pct < 0 ? '−' : '±'}${Math.abs(pct)}%`;
}

/** A temperature against the other period, as a difference in degrees: "era 25,2 °C · −0,3 °C". */
export function comparisonDegrees(now: number | null, before: number | null, better: Better): Comparison {
  if (before === null || !Number.isFinite(before)) return { text: 'nessun dato per il confronto', tone: 'none' };
  const d = (v: number) => v.toLocaleString('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const was = `era ${d(before)} °C`;
  if (now === null) return { text: was, tone: 'none' };
  const diff = Math.round((now - before) * 10) / 10;
  const text = `${was} · ${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${d(Math.abs(diff))} °C`;
  if (diff === 0) return { text, tone: 'same' };
  if (better === 'none') return { text, tone: 'none' };
  return { text, tone: (diff < 0) === (better === 'lower') ? 'better' : 'worse' };
}
