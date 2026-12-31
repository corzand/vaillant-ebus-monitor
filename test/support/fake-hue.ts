import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A Hue bridge on localhost over plain HTTP, for tests and `npm run dev`: one motion sensor with its
 * thermometer, a lamp, and every request recorded, so tests can prove that nothing is ever changed.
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
      const data = req.headers['hue-application-key'] === this.key ? this.resources(req.url ?? '') : undefined;
      res.writeHead(data ? 200 : req.headers['hue-application-key'] === this.key ? 404 : 403, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data ? { errors: [], data } : { errors: [{ description: 'Not Found' }], data: [] }));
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

  private resources(url: string): unknown[] | undefined {
    const id = (type: string) => `${this.ids}-${type}`;
    const service = (rtype: string) => ({ rid: id(rtype), rtype });
    const owner = { rid: id('device'), rtype: 'device' };
    switch (url.replace('/clip/v2/resource/', '')) {
      case 'device':
        return [
          { id: 'lamp', type: 'device', metadata: { name: 'Lampada' }, services: [{ rid: 'l1', rtype: 'light' }] },
          { id: id('device'), type: 'device', metadata: { name: this.sensorName }, services: ['motion', 'temperature', 'zigbee_connectivity', 'device_power'].map(service) },
        ];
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
