import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { HueConfig } from '../hue/bridge.ts';
import { readRooms, type Light, type Room } from '../hue/lights.ts';
import type { Logger } from '../log.ts';

/**
 * The Hue lights, switched from the dashboard and the watch (HUE_LIGHTS_CONTROL=on): a light or a room on,
 * off or to a brightness, and a scene of the Hue app. Only when a person asks: nothing here runs by itself.
 * This is the only code that sends anything but a GET to the bridge, and only the bodies of `requestsFor`:
 * names, rooms, scenes, switches and automations of the Hue app are never changed.
 */

export type LightCommand =
  | { light: string; on: boolean }
  | { light: string; brightness: number }
  | { room: string; on: boolean }
  | { room: string; brightness: number }
  | { scene: string };

/** `partly`: the bridge took the command, but says that a light may not have followed it. */
export type LightResult = 'done' | 'partly' | 'unknown';

/** A command as the dashboard sends it: one target and, but for a scene, one thing to do. Null for anything else. */
export function parseLightCommand(body: unknown): LightCommand | null {
  if (typeof body !== 'object' || body === null) return null;
  const { light, room, scene, on, brightness } = body as Record<string, unknown>;
  const targets = [light, room, scene].filter((t) => t !== undefined);
  if (targets.length !== 1 || typeof targets[0] !== 'string') return null;
  if (scene !== undefined) return on === undefined && brightness === undefined ? { scene: targets[0] } : null;
  const target = light !== undefined ? { light: targets[0] } : { room: targets[0] };
  if (typeof on === 'boolean' && brightness === undefined) return { ...target, on };
  if (on === undefined && typeof brightness === 'number' && Number.isInteger(brightness) && brightness >= 1 && brightness <= 100) return { ...target, brightness };
  return null;
}

export interface HueChange {
  path: string;
  body: object;
}

const change = (type: 'light' | 'grouped_light' | 'scene', id: string, body: object): HueChange => ({ path: `/clip/v2/resource/${type}/${id}`, body });
const lit = (brightness: number): object => ({ on: { on: true }, dimming: { brightness } });

/**
 * What to send for a command; null when its target is not among the lights, rooms and scenes the bridge has
 * just listed, or cannot be dimmed. A room's brightness changes the lights that are on and leaves the others
 * off; with none on that can be dimmed it turns the room on.
 */
export function requestsFor(command: LightCommand, rooms: readonly Room[]): HueChange[] | null {
  if ('scene' in command) {
    const scene = rooms.flatMap((r) => r.scenes).find((s) => s.id === command.scene);
    return scene ? [change('scene', scene.id, { recall: { action: 'active' } })] : null;
  }
  if ('light' in command) {
    const light = rooms.flatMap((r) => r.lights).find((l) => l.id === command.light);
    if (!light) return null;
    if ('on' in command) return [change('light', light.id, { on: { on: command.on } })];
    return light.brightness === null ? null : [change('light', light.id, lit(command.brightness))];
  }
  const room = rooms.find((r) => r.id === command.room);
  if (!room?.group) return null;
  if ('on' in command) return [change('grouped_light', room.group, { on: { on: command.on } })];
  const dimmable = (l: Light): boolean => l.brightness !== null;
  // A light without power keeps its last state in the bridge: it is not on.
  const shining = (l: Light): boolean => l.on && l.reachable && dimmable(l);
  if (!room.lights.some(dimmable)) return null;
  if (!room.lights.some(shining)) return [change('grouped_light', room.group, lit(command.brightness))];
  return room.lights.filter(shining).map((l) => change('light', l.id, lit(command.brightness)));
}

const TIMEOUT_MS = 5_000;

/** Sends one change. The bridge answers 200, or 207 when a light may not have followed; anything else is an error. */
export function sendChange(config: HueConfig, { path, body }: HueChange): Promise<'done' | 'partly'> {
  return new Promise((resolve, reject) => {
    const text = JSON.stringify(body);
    const options = { host: config.host, path, method: 'PUT', headers: { 'hue-application-key': config.key, 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } };
    const onResponse = (res: IncomingMessage): void => {
      res.resume();
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode === 200) resolve('done');
        else if (res.statusCode === 207) resolve('partly');
        else reject(new Error(`Hue: HTTP ${res.statusCode}`));
      });
    };
    // The bridge's certificate is self-signed, as in src/hue/bridge.ts.
    const req = config.httpPort === undefined ? httpsRequest({ ...options, rejectUnauthorized: false }, onResponse) : httpRequest({ ...options, port: config.httpPort }, onResponse);
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(text);
  });
}

export class HomeLights {
  /** Commands allowed (HUE_LIGHTS_CONTROL=on); otherwise the lights are only shown. */
  readonly control: boolean;
  private readonly config: HueConfig;
  private readonly log: Logger;
  private reading: Promise<Room[]> | null = null;

  constructor(config: HueConfig, control: boolean, log: Logger) {
    this.config = config;
    this.control = control;
    this.log = log;
  }

  /** The lights right now. Two pages open at once share one reading. */
  rooms(): Promise<Room[]> {
    this.reading ??= readRooms(this.config).finally(() => (this.reading = null));
    return this.reading;
  }

  /** Carries out a person's command; rejects when the bridge does not answer or refuses it. */
  async run(command: LightCommand): Promise<LightResult> {
    if (!this.control) throw new Error('light commands are off');
    const changes = requestsFor(command, await readRooms(this.config));
    if (!changes) return 'unknown';
    const results = [];
    for (const c of changes) results.push(await sendChange(this.config, c));
    const result = results.includes('partly') ? 'partly' : 'done';
    this.log('info', 'light command', { ...command, result });
    return result;
  }
}
