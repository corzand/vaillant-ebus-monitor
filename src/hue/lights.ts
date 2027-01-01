import { hueGet, serviceOf, type HueConfig, type HueResource } from './bridge.ts';

/**
 * The home's lights as the Hue bridge knows them, room by room, with their scenes. Read only: the
 * commands are in src/control/lights.ts. Zones are left out: their lights are already in the rooms.
 */

export interface Light {
  id: string;
  name: string;
  on: boolean;
  /** 1–100 %, also while off (what it comes back to); null if it cannot be dimmed. */
  brightness: number | null;
  /** False when the bridge does not reach it, usually because its power is cut at the wall. */
  reachable: boolean;
}

export interface Scene {
  id: string;
  name: string;
  /** Recalled, and no light changed since. */
  active: boolean;
  /** When it was last recalled, as the bridge says (ISO 8601); null = never. */
  lastUsed: string | null;
}

export interface Room {
  id: string;
  name: string;
  /** The bridge's group of the room's lights, for the commands to all of them; null for the lights in no room. */
  group: string | null;
  lights: Light[];
  scenes: Scene[];
}

interface LightResource extends HueResource {
  on?: { on?: boolean };
  dimming?: { brightness?: number };
}
interface RoomResource extends HueResource {
  children?: { rid: string; rtype: string }[];
}
interface SceneResource extends HueResource {
  group?: { rid: string };
  status?: { active?: string; last_recall?: string };
}
interface ConnectivityResource extends HueResource {
  status?: string;
}

export interface LightResources {
  rooms: readonly RoomResource[];
  lights: readonly LightResource[];
  scenes: readonly SceneResource[];
  connectivity: readonly ConnectivityResource[];
}

/** Id of the "room" with the lights that are in no room of the Hue app. */
export const NO_ROOM = 'none';

const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name, 'it', { numeric: true });

/** The bridge's resources as rooms, by name; the lights in no room last. */
export function roomsOf({ rooms, lights, scenes, connectivity }: LightResources): Room[] {
  // Only what the bridge says is lost: a status it does not know yet is not a light out of reach.
  const lost = new Set(connectivity.filter((c) => c.status !== undefined && c.status !== 'connected').map((c) => c.owner?.rid));
  const left = new Map(lights.map((l) => [l.id, l]));
  const take = (wanted: (l: LightResource) => boolean): Light[] => {
    const taken = [...left.values()].filter(wanted);
    for (const l of taken) left.delete(l.id);
    return taken
      .map((l) => ({
        id: l.id,
        name: l.metadata?.name ?? 'Luce',
        on: l.on?.on === true,
        brightness: typeof l.dimming?.brightness === 'number' ? Math.min(100, Math.max(1, Math.round(l.dimming.brightness))) : null,
        reachable: !lost.has(l.owner?.rid),
      }))
      .sort(byName);
  };
  const found = rooms
    .map((r) => {
      const children = new Set((r.children ?? []).map((c) => c.rid));
      return {
        id: r.id,
        name: r.metadata?.name ?? 'Stanza',
        group: serviceOf(r, 'grouped_light') ?? null,
        lights: take((l) => children.has(l.owner?.rid ?? '') || children.has(l.id)),
        scenes: scenes
          .filter((s) => s.group?.rid === r.id)
          .map((s) => ({ id: s.id, name: s.metadata?.name ?? 'Scena', active: s.status?.active !== undefined && s.status.active !== 'inactive', lastUsed: s.status?.last_recall ?? null }))
          .sort(byName),
      };
    })
    .filter((r) => r.lights.length > 0)
    .sort(byName);
  const others = take(() => true);
  return others.length > 0 ? [...found, { id: NO_ROOM, name: 'Altre luci', group: null, lights: others, scenes: [] }] : found;
}

const BASE = '/clip/v2/resource';
const TIMEOUT_MS = 5_000;

export async function readRooms(config: HueConfig): Promise<Room[]> {
  const get = <T>(type: string) => hueGet<T>(config, `${BASE}/${type}`, TIMEOUT_MS);
  const [rooms, lights, scenes, connectivity] = await Promise.all([
    get<RoomResource>('room'),
    get<LightResource>('light'),
    get<SceneResource>('scene'),
    get<ConnectivityResource>('zigbee_connectivity'),
  ]);
  return roomsOf({ rooms, lights, scenes, connectivity });
}
