/**
 * The sections of the dashboard and their addresses (`#/energia`, `#/energia/ricariche`…).
 * Pure: the tests import this file directly.
 */

export type Route = 'overview' | 'home' | 'energy' | 'heating' | 'dhw' | 'events';

export interface RouteInfo {
  id: Route;
  hash: string;
  /** Name in the tabs; `short` on the phone's bottom bar. */
  label: string;
  short: string;
  /** The section has the period bar (the overview is always "now and today", the home's lights just now). */
  period: boolean;
}

export const ROUTES: readonly RouteInfo[] = [
  { id: 'overview', hash: '#/', label: 'Panoramica', short: 'Panoramica', period: false },
  { id: 'home', hash: '#/casa', label: 'Casa', short: 'Casa', period: false },
  { id: 'energy', hash: '#/energia', label: 'Energia e spesa', short: 'Energia', period: true },
  { id: 'heating', hash: '#/riscaldamento', label: 'Riscaldamento', short: 'Riscaldamento', period: true },
  { id: 'dhw', hash: '#/acqua-calda', label: 'Acqua calda', short: 'Acqua', period: true },
  { id: 'events', hash: '#/eventi', label: 'Eventi', short: 'Eventi', period: true },
];

/** The section of an address hash; a sub-address (`#/energia/ricariche`) belongs to its section, anything else is the overview. */
export function routeOf(hash: string): RouteInfo {
  const path = hash.replace(/^#/, '').split('?')[0]!.replace(/\/+$/, '');
  const first = `#/${path.split('/').filter(Boolean)[0] ?? ''}`;
  return ROUTES.find((r) => r.hash === first) ?? ROUTES[0]!;
}

/** What makes a finger's move a swipe between sections: long enough, mostly sideways, quick. */
export const SWIPE = { minPx: 70, sidewaysRatio: 2, maxMs: 800 } as const;

/**
 * The section a swipe leads to: the next one in the bar when the finger moves left, the previous one
 * when it moves right; null for anything that is not a swipe, or past the first or last section.
 */
export function swipeTarget(current: Route, dx: number, dy: number, ms: number): RouteInfo | null {
  if (Math.abs(dx) < SWIPE.minPx || Math.abs(dx) < SWIPE.sidewaysRatio * Math.abs(dy) || ms > SWIPE.maxMs) return null;
  const i = ROUTES.findIndex((r) => r.id === current);
  return ROUTES[i + (dx < 0 ? 1 : -1)] ?? null;
}
