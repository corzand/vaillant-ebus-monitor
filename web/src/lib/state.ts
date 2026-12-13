import { derived, writable } from 'svelte/store';
import { compareFromQuery, compareSpan, type CompareMode } from '../compare';
import { fromQuery, resolve, samePeriod, toQuery, type Period, type Span } from '../period';
import { nowSec } from './dom';

/**
 * The one period of the sections (charts, totals, days, events), in the address (`?range=7`,
 * `?from=…&to=…`) next to the section (`#/energia`): moving between sections keeps it.
 */
export let period: Period = fromQuery(location.search) ?? { preset: '1' };
/**
 * Span on screen. Loaders compare their own span with this one when the answer arrives: after a
 * newer change it is another object, and the stale answer is dropped.
 */
export let shown: Span = resolve(period, nowSec());

/** The span on screen, for the sections to load on (each change is a new load). */
export const periodSpan = writable<Span>(shown);
export const periodStore = writable<Period>(period);
export const canGoBack = writable(false);

/** The period to compare with (`&cmp=prev` or `&cmp=year` in the address), and its span; null: none. */
export let compare: CompareMode = compareFromQuery(location.search);
export const compareStore = writable<CompareMode>(compare);
export const compareSpanStore = derived([periodSpan, compareStore], ([span, mode]) => compareSpan(span, mode));

/** Period and comparison in the address, the section after the hash. */
function writeAddress(): void {
  history.replaceState(null, '', `${location.pathname}?${toQuery(period)}${compare === 'none' ? '' : `&cmp=${compare}`}${location.hash}`);
}

export function setCompare(mode: CompareMode): void {
  compare = mode;
  compareStore.set(mode);
  writeAddress();
}

/** Periods to go back to, most recent last (button ↶ and double click on a chart). */
const previous: Period[] = [];
const MAX_PREVIOUS = 30;

/** The same period again, now: a preset slides with the clock. */
export function reload(): void {
  shown = resolve(period, nowSec());
  periodSpan.set(shown);
}

export function setPeriod(next: Period, remember = true): void {
  if (remember && !samePeriod(next, period)) {
    previous.push(period);
    if (previous.length > MAX_PREVIOUS) previous.shift();
  }
  period = next;
  periodStore.set(next);
  canGoBack.set(previous.length > 0);
  writeAddress();
  reload();
}

export function goBack(): void {
  const before = previous.pop();
  canGoBack.set(previous.length > 0);
  if (before) setPeriod(before, false);
}

/** A mouse button is down: the periodic refresh waits, so that it does not redraw a chart under a drag. */
export let pointerDown = false;
window.addEventListener('mousedown', () => (pointerDown = true));
window.addEventListener('mouseup', () => (pointerDown = false));
