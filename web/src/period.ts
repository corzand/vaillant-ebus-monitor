/**
 * The dashboard's single period: charts, daily table and events all follow it.
 * A preset slides with the clock (the page refreshes it every few minutes); an explicit period,
 * typed in or dragged on a chart, stays where it is.
 *
 * Pure functions, no DOM: the tests import this file directly.
 */

export type Preset = '1' | '7' | '30' | 'season';
export type Span = { from: number; to: number };
export type Period = { preset: Preset } | Span;

export const PRESETS: readonly Preset[] = ['1', '7', '30', 'season'];

/** The server refuses longer spans (`MAX_SPAN_SEC` in src/web/server.ts). */
export const MAX_SPAN_SEC = 400 * 86_400;

/** A narrower drag is widened around its centre: with one sample a minute, less is a handful of points. */
export const MIN_ZOOM_SEC = 20 * 60;

const isPreset = (value: string | null): value is Preset => PRESETS.includes(value as Preset);

/** Heating season: from 1 October. Until the next October, the season is the one that started last year. */
export function seasonStart(nowSec: number): number {
  const d = new Date(nowSec * 1000);
  const year = d.getMonth() >= 9 ? d.getFullYear() : d.getFullYear() - 1;
  return Math.floor(new Date(year, 9, 1).getTime() / 1000);
}

/** The span a period covers now. A preset ends a minute from now, so the latest sample is always inside. */
export function resolve(period: Period, nowSec: number): Span {
  if (!('preset' in period)) return { from: period.from, to: period.to };
  const to = nowSec + 60;
  return { from: period.preset === 'season' ? seasonStart(nowSec) : to - Number(period.preset) * 86_400, to };
}

export function samePeriod(a: Period, b: Period): boolean {
  if ('preset' in a || 'preset' in b) return 'preset' in a && 'preset' in b && a.preset === b.preset;
  return a.from === b.from && a.to === b.to;
}

/** Why a typed span cannot be shown, or `null` when it can. */
export function spanError(span: Span): string | null {
  if (span.to <= span.from) return 'La fine del periodo deve venire dopo l’inizio';
  if (span.to - span.from > MAX_SPAN_SEC) return 'Periodo troppo lungo: al massimo 400 giorni';
  return null;
}

/** Period of a drag between two instants: in order, at least `MIN_ZOOM_SEC` long, on whole minutes. */
export function zoomSpan(a: number, b: number): Span {
  let from = Math.min(a, b);
  let to = Math.max(a, b);
  if (to - from < MIN_ZOOM_SEC) {
    const middle = Math.round((from + to) / 120) * 60;
    from = middle - MIN_ZOOM_SEC / 2;
    to = middle + MIN_ZOOM_SEC / 2;
  }
  return { from: Math.floor(from / 60) * 60, to: Math.ceil(to / 60) * 60 };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Local calendar day, `YYYY-MM-DD`. */
export function localDay(sec: number): string {
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local time as `YYYY-MM-DDTHH:MM`, the value of an `<input type="datetime-local">`. */
export function toLocalInput(sec: number): string {
  const d = new Date(sec * 1000);
  return `${localDay(sec)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Reads a `datetime-local` value (local time); `null` when it is empty or malformed. */
export function fromLocalInput(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map((part) => Number(part ?? 0)) as [number, number, number, number, number, number];
  const d = new Date(year, month - 1, day, hour, minute, second);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null; // 31/02 and the like
  return Math.floor(d.getTime() / 1000);
}

/**
 * Calendar days a span touches, inclusive. A span ending exactly at midnight does not touch the
 * day that starts there.
 */
export function daysOf(span: Span): { first: string; last: string } {
  return { first: localDay(span.from), last: localDay(span.to - 1) };
}

/** `YYYY-MM-DD` shifted by whole days (noon avoids the daylight-saving hour). */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return localDay(new Date(y, m - 1, d + days, 12).getTime() / 1000);
}

/** Query string of a period: `range=7`, or `from=…&to=…` in local time (readable, bookmarkable). */
export function toQuery(period: Period): string {
  return 'preset' in period ? `range=${period.preset}` : `from=${toLocalInput(period.from)}&to=${toLocalInput(period.to)}`;
}

/** Period in an address (`?range=7` or `?from=…&to=…`); `null` when there is none or it is not valid. */
export function fromQuery(search: string): Period | null {
  const params = new URLSearchParams(search);
  const range = params.get('range');
  if (isPreset(range)) return { preset: range };
  const from = fromLocalInput(params.get('from') ?? '');
  const to = fromLocalInput(params.get('to') ?? '');
  if (from === null || to === null) return null;
  const span = { from, to };
  return spanError(span) === null ? span : null;
}
