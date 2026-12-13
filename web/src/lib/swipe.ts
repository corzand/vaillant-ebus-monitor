import { get } from 'svelte/store';
import { swipeTarget } from '../routes';
import { route } from './router';

/** Touches that start this close to the screen's sides belong to the system's back gesture. */
const EDGE_PX = 24;

/**
 * Swiping sideways moves to the next or previous section (on touch screens). Not when the touch starts
 * on a form field or on something that scrolls sideways itself (wide tables), with two fingers, or on
 * a zoomed page. Returns the function that removes it.
 */
export function enableSwipe(area: HTMLElement): () => void {
  let start: { x: number; y: number; t: number } | null = null;

  const onStart = (e: TouchEvent): void => {
    start = null;
    const touch = e.touches[0];
    if (e.touches.length !== 1 || !touch) return;
    if (touch.clientX < EDGE_PX || touch.clientX > window.innerWidth - EDGE_PX) return;
    if ((window.visualViewport?.scale ?? 1) > 1.01) return;
    if (ownGesture(e.target)) return;
    start = { x: touch.clientX, y: touch.clientY, t: e.timeStamp };
  };

  const onEnd = (e: TouchEvent): void => {
    const touch = e.changedTouches[0];
    const from = start;
    start = null;
    if (!from || !touch || e.touches.length > 0) return;
    if ((window.getSelection()?.toString() ?? '') !== '') return;
    const target = swipeTarget(get(route).id, touch.clientX - from.x, touch.clientY - from.y, e.timeStamp - from.t);
    if (target) location.hash = target.hash;
  };

  const cancel = (): void => {
    start = null;
  };

  area.addEventListener('touchstart', onStart, { passive: true });
  area.addEventListener('touchend', onEnd, { passive: true });
  area.addEventListener('touchcancel', cancel, { passive: true });
  return () => {
    area.removeEventListener('touchstart', onStart);
    area.removeEventListener('touchend', onEnd);
    area.removeEventListener('touchcancel', cancel);
  };
}

/** The touch belongs to a field or to an element that scrolls sideways. */
function ownGesture(target: EventTarget | null): boolean {
  for (let el = target instanceof Element ? target : null; el && el !== document.body; el = el.parentElement) {
    if (el.matches('input, textarea, select, [contenteditable], .no-swipe')) return true;
    if (el.scrollWidth > el.clientWidth + 1) {
      const overflow = getComputedStyle(el).overflowX;
      if (overflow === 'auto' || overflow === 'scroll') return true;
    }
  }
  return false;
}
