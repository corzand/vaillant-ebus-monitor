import { writable } from 'svelte/store';
import { routeOf, type RouteInfo } from '../routes';

/** The section on screen, from the address hash. */
export const route = writable<RouteInfo>(routeOf(location.hash));
window.addEventListener('hashchange', () => route.set(routeOf(location.hash)));
