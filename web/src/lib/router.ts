import { writable } from 'svelte/store';
import { ROUTES, routeOf, type RouteInfo } from '../routes';

let current = routeOf(location.hash);

/** The section on screen, from the address hash, and the whole hash (for a section's sub-views). */
export const route = writable<RouteInfo>(current);
export const hash = writable<string>(location.hash);

/**
 * Where the last change of section went in the bar: 1 to the right, -1 to the left, 0 within the same
 * section. Set before `route` changes, so the new section slides in from the right side.
 */
export let lastMove = 0;

window.addEventListener('hashchange', () => {
  const next = routeOf(location.hash);
  lastMove = Math.sign(ROUTES.indexOf(next) - ROUTES.indexOf(current));
  current = next;
  route.set(next);
  hash.set(location.hash);
});
