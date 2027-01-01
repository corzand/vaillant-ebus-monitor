/**
 * The lights of the "Casa" section: what a room's line says, and what a command changes on screen before
 * the bridge confirms it. Pure: the tests import this file directly.
 */

export interface Light {
  id: string;
  name: string;
  on: boolean;
  /** 1–100 %, also while off; null if it cannot be dimmed. */
  brightness: number | null;
  reachable: boolean;
}

export interface Scene {
  id: string;
  name: string;
  active: boolean;
  lastUsed: string | null;
}

export interface Room {
  id: string;
  name: string;
  /** Null for the lights in no room: only one by one. */
  group: string | null;
  lights: Light[];
  scenes: Scene[];
}

export interface LightsAnswer {
  available: boolean;
  control: boolean;
  rooms: Room[];
}

export type LightCommand =
  | { light: string; on: boolean }
  | { light: string; brightness: number }
  | { room: string; on: boolean }
  | { room: string; brightness: number }
  | { scene: string };

/** A light without power keeps its last state in the bridge: it is not on. */
export const shining = (l: Light): boolean => l.on && l.reachable;

const average = (values: number[]): number => Math.round(values.reduce((a, v) => a + v, 0) / values.length);

const dimmedOn = (l: Light): boolean => shining(l) && l.brightness !== null;

/** Whether the slider of some lights shows a light that is on. */
export const lit = (lights: readonly Light[]): boolean => lights.some(dimmedOn);

/**
 * Where the slider of some lights stands, 1–100: with none on, at the brightness they come back on with.
 * Null when none can be dimmed.
 */
export function level(lights: readonly Light[]): number | null {
  const shown = lit(lights) ? lights.filter(dimmedOn) : lights.filter((l) => l.brightness !== null);
  return shown.length > 0 ? average(shown.map((l) => l.brightness!)) : null;
}

/** "Tutte spente", "1 accesa su 3", "Accesa"…, and the lights without power. */
export function describeRoom({ lights }: Pick<Room, 'lights'>): string {
  const on = lights.filter(shining).length;
  const lost = lights.filter((l) => !l.reachable).length;
  const reached = lights.length - lost;
  const one = lights.length === 1;
  if (reached === 0) return one ? 'Senza corrente' : 'Tutte senza corrente';
  const state = one ? (on ? 'Accesa' : 'Spenta') : on === 0 ? 'Tutte spente' : on === lights.length ? 'Tutte accese' : `${on} ${on === 1 ? 'accesa' : 'accese'} su ${lights.length}`;
  return lost > 0 ? `${state}, ${lost} senza corrente` : state;
}

/** The command of a slider let go at `value`: a brightness, never "off", which is the switch's. */
export const slideTo = (target: { light: string } | { room: string }, value: number): LightCommand => ({ ...target, brightness: Math.min(100, Math.max(1, Math.round(value))) });

/** What the command acts on: a newer command to the same target replaces one still waiting. */
export const targetOf = (c: LightCommand): string => ('light' in c ? `light ${c.light}` : 'room' in c ? `room ${c.room}` : `scene ${c.scene}`);

/** The rooms as they should be after the command. A scene only shows as chosen: its lights come with the next reading. */
export function applyCommand(rooms: readonly Room[], c: LightCommand): Room[] {
  return rooms.map((room) => {
    const mine = 'light' in c ? room.lights.some((l) => l.id === c.light) : 'room' in c ? room.id === c.room : room.scenes.some((s) => s.id === c.scene);
    if (!mine) return room;
    const scenes = room.scenes.map((s) => ({ ...s, active: 'scene' in c && s.id === c.scene }));
    if ('scene' in c) return { ...room, scenes };
    const someOn = lit(room.lights);
    const lights = room.lights.map((l) => {
      if (!l.reachable || ('light' in c && l.id !== c.light)) return l;
      if ('on' in c) return { ...l, on: c.on };
      // A room's brightness leaves off the lights that are off, unless they all are.
      if ('room' in c && someOn && !l.on) return l;
      return { ...l, on: true, ...(l.brightness === null ? {} : { brightness: c.brightness }) };
    });
    return { ...room, lights, scenes };
  });
}

/** Scenes in view before "Altre scene". */
export const SCENES_SHOWN = 4;

/** The scenes used last come first, then the others by name; the active one is always in view. */
export function splitScenes(scenes: readonly Scene[]): { first: Scene[]; others: Scene[] } {
  const sorted = [...scenes].sort((a, b) => (b.lastUsed ?? '').localeCompare(a.lastUsed ?? '') || a.name.localeCompare(b.name, 'it'));
  // One more than fits is not worth a fold.
  const shown = sorted.length <= SCENES_SHOWN + 1 ? sorted.length : SCENES_SHOWN;
  const first = sorted.slice(0, shown);
  const others = sorted.slice(shown);
  const active = others.findIndex((s) => s.active);
  return active < 0 ? { first, others } : { first: [...first, ...others.splice(active, 1)], others };
}
