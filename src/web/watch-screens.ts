import { HOME_TIME_ZONE } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { parseLightCommand, type LightCommand } from '../control/lights.ts';
import { parseShutterCommand, type ShutterCommand, type ShutterView } from '../control/shutters.ts';
import type { Light, Room } from '../hue/lights.ts';
import { parseAlarmCommand, type AlarmCommand } from './watch-alarm.ts';

/**
 * The watch's other screens, next to the home's (watch.ts): the lights, the shutters, and the alarm with the gate
 * (watch-alarm.ts). Like there, the watch only paints them. Their commands are the dashboard's, within the same
 * controllers: on, off and brightness of a room or a light; open, stop and close of one shutter. No scenes: too
 * many for a wrist.
 */

/** In the order of the swipes. The alarm is the last: coming to it connects to the panel, and nobody passes through. */
export const WATCH_SCREENS = ['home', 'lights', 'shutters', 'alarm'] as const;
export type WatchScreen = (typeof WATCH_SCREENS)[number];
/** What GET answers with, when asked for a screen by name; the home for a name it does not know. */
export const screenOf = (name: string | null): WatchScreen => WATCH_SCREENS.find((s) => s === name) ?? 'home';

/** One touch gives it, and the screen stays where it is: no question, no message when all goes well. */
export interface QuickButton {
  /** See `parseScreenCommand`. */
  command: string;
  label: string;
  tone: 'go' | 'stop' | 'plain';
  quick: true;
  /** It can be pressed again after this long, without waiting for the answer. */
  holdMs?: number;
  /** Why it has no effect now: it stays in its place, grey. */
  off?: string;
}

/** Asks on the screen first, with the word that confirms, and shows `busy` until the answer. */
export interface AskButton {
  command: string;
  label: string;
  tone: 'go' | 'stop' | 'plain';
  quick?: false;
  confirm: string;
  yes: string;
  busy: string;
  off?: string;
}
export type ScreenButton = QuickButton | AskButton;

export interface ScreenRow {
  title: string;
  detail: string;
  tone: 'on' | 'off' | 'warn' | 'bad';
  /** Side by side, at most three. */
  buttons?: ScreenButton[];
}

/** As the home's answer (WatchAnswer), for a screen. */
export interface ScreenAnswer {
  v: 1;
  at: string;
  screen: WatchScreen;
  screens: WatchScreen[];
  /** At the top, with `at`. */
  title: string;
  rows: ScreenRow[];
  /** In how many seconds to ask again, by itself and only while somebody is looking; absent: when the user asks. */
  again?: number;
  /** Something is on its way that takes a while: the watch stays lit until an answer without this, and then vibrates. */
  waiting?: true;
  /** After a command; the message is empty when all went well, for the row says it. */
  outcome?: { done: boolean; message: string };
}

export type ScreenCommand = { screen: 'lights'; command: LightCommand } | { screen: 'shutters'; command: ShutterCommand } | { screen: 'alarm'; command: AlarmCommand };

/**
 * "room:<id>:on", "light:<id>:off", "light:<id>:60", "shutter:<id>:close", and those of `parseAlarmCommand`: a
 * command as the watch sends it back; null for anything else. What each may be told is up to the dashboard's own
 * readers.
 */
export function parseScreenCommand(text: unknown): ScreenCommand | null {
  const alarm = typeof text === 'string' ? parseAlarmCommand(text) : null;
  if (alarm) return { screen: 'alarm', command: alarm };
  const m = typeof text === 'string' ? /^(room|light|shutter):([\w-]{1,64}):([a-z]+|\d{1,3})$/.exec(text) : null;
  if (!m) return null;
  const [, kind, id, what] = m as unknown as [string, 'room' | 'light' | 'shutter', string, string];
  if (kind === 'shutter') {
    const command = MOVES.some((b) => b.move === what) ? parseShutterCommand({ shutter: id, move: what }) : null;
    return command && { screen: 'shutters', command };
  }
  const change = what === 'on' || what === 'off' ? { on: what === 'on' } : /^\d/.test(what) ? { brightness: Number(what) } : null;
  const command = change && parseLightCommand({ [kind]: id, ...change });
  return command && { screen: 'lights', command };
}

const STEP = 25;
const LEAST = 5;

/** A light without power keeps its last state in the bridge: it is not on. */
const shining = (l: Light): boolean => l.on && l.reachable;

/** On or off, and how bright when it can be dimmed. */
function lightButtons(target: string, lights: readonly Light[]): QuickButton[] {
  const on = lights.some(shining);
  const button = (what: string | number, label: string, tone: QuickButton['tone']): QuickButton => ({ command: `${target}:${what}`, label, tone, quick: true });
  if (!on) return [button('on', 'Accendi', 'go')];
  const now = level(lights);
  if (now === null) return [button('off', 'Spegni', 'plain')];
  const less = Math.max(LEAST, now - STEP);
  const more = Math.min(100, now + STEP);
  return [
    { ...button(less, '−', 'plain'), ...(now <= LEAST ? { off: 'Già al minimo' } : {}) },
    button('off', 'Spegni', 'plain'),
    { ...button(more, '+', 'plain'), ...(now >= 100 ? { off: 'Già al massimo' } : {}) },
  ];
}

/** The brightness of the lights that are on, %; null when none of them can be dimmed. */
function level(lights: readonly Light[]): number | null {
  const on = lights.filter(shining).flatMap((l) => l.brightness ?? []);
  return on.length > 0 ? Math.round(on.reduce((a, v) => a + v, 0) / on.length) : null;
}

function lightRow(title: string, target: string | null, lights: readonly Light[]): ScreenRow {
  const on = lights.filter(shining).length;
  const reached = lights.filter((l) => l.reachable).length;
  if (reached === 0) return { title, detail: 'senza corrente', tone: 'off' };
  const now = level(lights);
  const count = on === 0 ? (lights.length === 1 ? 'spenta' : 'tutte spente') : lights.length === 1 ? 'accesa' : on === lights.length ? 'tutte accese' : `${on} ${on === 1 ? 'accesa' : 'accese'} su ${lights.length}`;
  return { title, detail: now === null ? count : `${count} · ${now} %`, tone: on > 0 ? 'on' : 'off', ...(target ? { buttons: lightButtons(target, lights) } : {}) };
}

/** The rooms, then one by one the lights of those with more than one. */
export function lightRows(rooms: readonly Room[]): ScreenRow[] {
  const whole = rooms.filter((r) => r.group !== null);
  const single = rooms.filter((r) => r.group === null || r.lights.length > 1).flatMap((r) => r.lights);
  const rows = [...whole.map((r) => lightRow(r.name, `room:${r.id}`, r.lights)), ...single.map((l) => lightRow(l.name, `light:${l.id}`, [l]))];
  return rows.length > 0 ? rows : [{ title: 'Nessuna luce', detail: 'il Bridge Hue non ne ha', tone: 'off' }];
}

/** Without the remote's "my": on a shutter that is still, "stop" may already be one. */
const MOVES = [
  { move: 'open', label: 'Apri', done: 'apri', tone: 'plain' },
  { move: 'stop', label: 'Ferma', done: 'ferma', tone: 'stop' },
  { move: 'close', label: 'Chiudi', done: 'chiudi', tone: 'plain' },
] as const;

const clock = new Intl.DateTimeFormat('it-IT', { timeZone: HOME_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('it-IT', { timeZone: HOME_TIME_ZONE, day: '2-digit', month: '2-digit' });

/** Never "closed": a shutter does not say where it is, only what it was told from here. */
function lastText({ last }: ShutterView, now: UnixSeconds): string {
  if (!last) return 'nessun comando finora';
  const [then, today] = [day.format(last.ts * 1000), day.format(now * 1000)];
  return `ultimo: ${MOVES.find((m) => m.move === last.move)?.done ?? last.move}, ${then === today ? '' : `${then} `}${clock.format(last.ts * 1000)}`;
}

const capital = (s: string): string => s.charAt(0).toLocaleUpperCase('it') + s.slice(1);

export function shutterRows(shutters: readonly ShutterView[], now: UnixSeconds): ScreenRow[] {
  if (shutters.length === 0) return [{ title: 'Nessuna persiana', detail: 'il TaHoma non ne ha', tone: 'off' }];
  return shutters.map((s) => ({
    title: capital(s.name),
    detail: lastText(s, now),
    tone: 'off',
    buttons: MOVES.map(({ move, label, tone }): QuickButton => ({ command: `shutter:${s.id}:${move}`, label, tone, quick: true })),
  }));
}
