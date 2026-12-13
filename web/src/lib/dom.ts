/** Helpers of the dashboard's imperative sections: numbers, dates, elements, API calls. */

/**
 * An element of the page by id. A section that is no longer on screen has no elements: a late answer
 * of its loaders then draws into a detached element and is lost, as it should.
 */
export const $ = (id: string): HTMLElement => document.getElementById(id) ?? document.createElement('div');

export const formatters = new Map<number, Intl.NumberFormat>();
export function fmt(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  let f = formatters.get(digits);
  if (!f) formatters.set(digits, (f = new Intl.NumberFormat('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits })));
  return f.format(value);
}

export const withUnit = (value: number | null | undefined, unit: string, digits = 1) => (value === null || value === undefined ? '—' : `${fmt(value, digits)} ${unit}`);

export const dateTime = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
export const dayName = new Intl.DateTimeFormat('it-IT', { weekday: 'short', day: '2-digit', month: '2-digit' });

export function duration(sec: number | null): string {
  if (sec === null) return '—';
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
}

export const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export const nowSec = () => Math.floor(Date.now() / 1000);

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? response.statusText);
  return body;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function card(title: string, value: string, sub?: string, on = false): HTMLElement {
  const c = el('div', undefined, on ? 'card on' : 'card');
  c.append(el('div', title, 'label'), el('div', value, 'value'));
  if (sub) c.append(el('div', sub, 'sub'));
  return c;
}

export const clock = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
export const at = (ts: number) => clock.format(new Date(ts * 1000));
