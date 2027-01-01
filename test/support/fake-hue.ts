import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

interface FakeLight {
  name: string;
  room: string;
  on: boolean;
  /** Undefined = it cannot be dimmed. */
  brightness?: number;
  /** False = its power is cut: the bridge keeps its last state. */
  reachable: boolean;
}

const lamp = (name: string, room: string, on: boolean, brightness?: number): FakeLight => ({ name, room, on, reachable: true, ...(brightness === undefined ? {} : { brightness }) });

interface Change {
  on?: { on: boolean };
  dimming?: { brightness: number };
}

/**
 * A Hue bridge on localhost over plain HTTP, for tests and `npm run dev`: one motion sensor with its
 * thermometer, a few lamps in three rooms with their scenes, and every request recorded, so tests can prove
 * what is changed and that nothing else ever is.
 */
export class FakeHue {
  readonly key = 'fake-key';
  sensorName = 'Sensore bagno';
  temp: unknown = 19.2;
  valid = true;
  enabled = true;
  changed = '2026-12-30T07:57:31.422Z';
  connectivity = 'connected';
  battery = 6;
  /** Prefix of the sensor's ids: another one is another sensor, as after a replacement. */
  ids = 'a';
  readonly requests: string[] = [];
  /** By id; the rooms are `room-<name>`, their groups `group-<name>`. */
  readonly lights: Record<string, FakeLight> = {
    l1: lamp('Lampada', 'Soggiorno', true, 60),
    l2: lamp('Piantana', 'Soggiorno', false, 100),
    l3: lamp('Comodino 1', 'Camera', false, 40),
    l4: lamp('Comodino 2', 'Camera', false, 40),
    l5: lamp('Lampadario', 'Studio', false, 80),
  };
  readonly scenes: Record<string, { name: string; room: string; brightness: number; active: boolean; lastUsed?: string }> = {
    s1: { name: 'Relax', room: 'Soggiorno', brightness: 35, active: false, lastUsed: '2026-01-10T18:00:00.000Z' },
    s2: { name: 'Lettura', room: 'Soggiorno', brightness: 100, active: false },
    s3: { name: 'Luce soffusa', room: 'Soggiorno', brightness: 20, active: false, lastUsed: '2026-01-12T20:00:00.000Z' },
    s4: { name: 'Energia', room: 'Soggiorno', brightness: 100, active: false },
    s5: { name: 'Tramonto', room: 'Soggiorno', brightness: 50, active: false },
    s6: { name: 'Luce notturna', room: 'Camera', brightness: 1, active: false },
  };
  /** What was sent with each PUT, in order. */
  readonly changes: { path: string; body: unknown }[] = [];
  private readonly streams = new Set<ServerResponse>();
  private server: Server | null = null;

  async start(port = 0): Promise<number> {
    this.server = createServer((req, res) => {
      this.requests.push(`${req.method} ${req.url}`);
      if (req.url === '/eventstream/clip/v2') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(': hi\n\n');
        this.streams.add(res);
        res.on('close', () => this.streams.delete(res));
        return;
      }
      const answer = (status: number, data: unknown[], error?: string): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ errors: error ? [{ description: error }] : [], data }));
      };
      if (req.headers['hue-application-key'] !== this.key) return answer(403, [], 'Forbidden');
      if (req.method === 'PUT') {
        let text = '';
        req.on('data', (c: Buffer) => (text += c.toString()));
        req.on('end', () => {
          const lost = this.change(req.url ?? '', JSON.parse(text) as Change);
          if (lost === undefined) answer(404, [], 'Not Found');
          else answer(lost ? 207 : 200, [], lost ? 'device (light) has communication issues, command (.on) may not have effect' : undefined);
        });
        return;
      }
      const data = req.method === 'GET' ? this.resources(req.url ?? '') : undefined;
      if (data) answer(200, data);
      else answer(404, [], 'Not Found');
    });
    await new Promise<void>((resolve) => this.server!.listen(port, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  /** The sensor sees somebody (or no longer does): sent to whoever listens to the event stream. */
  motion(motion = true): void {
    const events = [{ type: 'update', data: [{ id: `${this.ids}-motion`, type: 'motion', motion: { motion, motion_report: { changed: this.changed, motion } } }] }];
    for (const res of this.streams) res.write(`id: 1:0\ndata: ${JSON.stringify(events)}\n\n`);
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  /** Carries out a PUT: true when a light did not get it, undefined for what the bridge does not have. */
  private change(url: string, body: Change): boolean | undefined {
    this.changes.push({ path: url, body });
    const [type, id = ''] = url.replace('/clip/v2/resource/', '').split('/');
    const scene = type === 'scene' ? this.scenes[id] : undefined;
    const all = Object.entries(this.lights);
    const targets = type === 'light' ? all.filter(([i]) => i === id) : all.filter(([, l]) => (scene ? l.room === scene.room : type === 'grouped_light' && id === `group-${l.room}`));
    if (targets.length === 0) return undefined;
    for (const [, l] of targets) {
      if (!l.reachable) continue;
      l.on = scene ? true : (body.on?.on ?? l.on);
      const brightness = scene?.brightness ?? body.dimming?.brightness;
      if (brightness !== undefined && l.brightness !== undefined) l.brightness = brightness;
      for (const s of Object.values(this.scenes)) if (s.room === l.room) s.active = s === scene;
    }
    if (scene) scene.lastUsed = new Date().toISOString();
    return targets.some(([, l]) => !l.reachable);
  }

  private resources(url: string): unknown[] | undefined {
    const rooms = [...new Set(Object.values(this.lights).map((l) => l.room))];
    const lights = Object.entries(this.lights);
    const id = (type: string) => `${this.ids}-${type}`;
    const service = (rtype: string) => ({ rid: id(rtype), rtype });
    const owner = { rid: id('device'), rtype: 'device' };
    switch (url.replace('/clip/v2/resource/', '')) {
      case 'device':
        return [
          ...lights.map(([i, l]) => ({ id: `lamp-${i}`, type: 'device', metadata: { name: l.name }, services: [{ rid: i, rtype: 'light' }] })),
          { id: id('device'), type: 'device', metadata: { name: this.sensorName }, services: ['motion', 'temperature', 'zigbee_connectivity', 'device_power'].map(service) },
        ];
      case 'room':
        return rooms.map((r) => ({
          id: `room-${r}`,
          type: 'room',
          metadata: { name: r },
          children: lights.filter(([, l]) => l.room === r).map(([i]) => ({ rid: `lamp-${i}`, rtype: 'device' })),
          services: [{ rid: `group-${r}`, rtype: 'grouped_light' }],
        }));
      case 'light':
        return lights.map(([i, l]) => ({ id: i, type: 'light', owner: { rid: `lamp-${i}`, rtype: 'device' }, metadata: { name: l.name }, on: { on: l.on }, ...(l.brightness === undefined ? {} : { dimming: { brightness: l.brightness } }) }));
      case 'scene':
        return Object.entries(this.scenes).map(([i, s]) => ({ id: i, type: 'scene', group: { rid: `room-${s.room}`, rtype: 'room' }, metadata: { name: s.name }, status: { active: s.active ? 'static' : 'inactive', ...(s.lastUsed ? { last_recall: s.lastUsed } : {}) } }));
      case 'zigbee_connectivity':
        return lights.map(([i, l]) => ({ id: `zigbee-${i}`, type: 'zigbee_connectivity', owner: { rid: `lamp-${i}`, rtype: 'device' }, status: l.reachable ? 'connected' : 'connectivity_issue' }));
      case `temperature/${id('temperature')}`:
        return [{ id: id('temperature'), type: 'temperature', owner, enabled: this.enabled, temperature: { temperature: this.temp, temperature_valid: this.valid, temperature_report: { changed: this.changed, temperature: this.temp } } }];
      case `zigbee_connectivity/${id('zigbee_connectivity')}`:
        return [{ id: id('zigbee_connectivity'), type: 'zigbee_connectivity', owner, status: this.connectivity }];
      case `device_power/${id('device_power')}`:
        return [{ id: id('device_power'), type: 'device_power', owner, power_state: { battery_state: 'normal', battery_level: this.battery } }];
      default:
        return undefined;
    }
  }
}
