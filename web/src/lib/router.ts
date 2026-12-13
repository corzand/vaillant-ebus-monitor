import { writable } from 'svelte/store';
import { routeOf, type RouteInfo } from '../routes';

/** The section on screen, from the address hash, and the whole hash (for a section's sub-views). */
export const route = writable<RouteInfo>(routeOf(location.hash));
export const hash = writable<string>(location.hash);
window.addEventListener('hashchange', () => {
  route.set(routeOf(location.hash));
  hash.set(location.hash);
});
