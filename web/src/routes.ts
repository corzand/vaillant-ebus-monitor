/**
 * The sections of the dashboard and their addresses (`#/energia`, `#/energia/ricariche`…).
 * Pure: the tests import this file directly.
 */

export type Route = 'overview' | 'energy' | 'heating' | 'dhw' | 'events';

export interface RouteInfo {
  id: Route;
  hash: string;
  /** Name in the tabs; `short` on the phone's bottom bar. */
  label: string;
  short: string;
  /** The section has the period bar (the overview is always "now and today"). */
  period: boolean;
}

export const ROUTES: readonly RouteInfo[] = [
  { id: 'overview', hash: '#/', label: 'Panoramica', short: 'Panoramica', period: false },
  { id: 'energy', hash: '#/energia', label: 'Energia e spesa', short: 'Energia', period: true },
  { id: 'heating', hash: '#/riscaldamento', label: 'Riscaldamento', short: 'Riscaldamento', period: true },
  { id: 'dhw', hash: '#/acqua-calda', label: 'Acqua calda', short: 'Acqua calda', period: true },
  { id: 'events', hash: '#/eventi', label: 'Eventi', short: 'Eventi', period: true },
];

/** The section of an address hash; a sub-address (`#/energia/ricariche`) belongs to its section, anything else is the overview. */
export function routeOf(hash: string): RouteInfo {
  const path = hash.replace(/^#/, '').split('?')[0]!.replace(/\/+$/, '');
  const first = `#/${path.split('/').filter(Boolean)[0] ?? ''}`;
  return ROUTES.find((r) => r.hash === first) ?? ROUTES[0]!;
}
