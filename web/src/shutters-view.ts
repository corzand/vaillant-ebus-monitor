/** The shutters of the "Casa" section: their buttons, and the one thing known of each. Pure: the tests import this file directly. */

export type Move = 'open' | 'stop' | 'close' | 'my';

export interface LastMove {
  move: Move;
  ts: number;
}

export interface Shutter {
  id: string;
  name: string;
  /** The last command the app sent; null = none yet. */
  last: LastMove | null;
}

export interface ShuttersAnswer {
  available: boolean;
  control: boolean;
  shutters: Shutter[];
}

/** The buttons, in this order; `done` completes "Ultimo comando: …". */
export const MOVES: readonly { move: Move; label: string; done: string }[] = [
  { move: 'open', label: 'Apri', done: 'apri' },
  { move: 'stop', label: 'Ferma', done: 'ferma' },
  { move: 'close', label: 'Chiudi', done: 'chiudi' },
  { move: 'my', label: 'My', done: 'my' },
];

const clock = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long' });

/** "Ultimo comando: chiudi, alle 17:55", with the day when it is not today's. Never "closed": nobody knows. */
export function describeLast(last: LastMove | null, now: number): string {
  if (!last) return 'Nessun comando finora';
  const [then, today] = [new Date(last.ts * 1000), new Date(now * 1000)];
  const when = then.toDateString() === today.toDateString() ? `alle ${clock.format(then)}` : `${day.format(then)} alle ${clock.format(then)}`;
  return `Ultimo comando: ${MOVES.find((m) => m.move === last.move)?.done ?? last.move}, ${when}`;
}
