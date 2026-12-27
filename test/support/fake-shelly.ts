import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A first-generation Shelly 1PM on localhost, for tests and `npm run dev`: answers `GET /status` and
 * records every request, so tests can prove that nothing but the status is ever asked.
 */
export class FakeShelly {
  on = true;
  powerW = 1.76;
  /** 'answer' as the device does; 'silent' never answers; 'error' says 500. */
  mode: 'answer' | 'silent' | 'error' = 'answer';
  /** False: a Shelly 1, whose meter is always 0 W and has no energy counter. */
  hasMeter = true;
  readonly requests: string[] = [];
  private server: Server | null = null;

  async start(port = 0): Promise<number> {
    this.server = createServer((req, res) => {
      this.requests.push(`${req.method} ${req.url}`);
      if (this.mode === 'silent') return;
      res.writeHead(this.mode === 'error' ? 500 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(this.status()));
    });
    await new Promise<void>((resolve) => this.server!.listen(port, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  private status(): unknown {
    return {
      relays: [{ ison: this.on, has_timer: false, overpower: false, source: 'cloud' }],
      meters: [this.hasMeter ? { power: this.powerW, overpower: 0, is_valid: true, timestamp: 1_798_385_793, counters: [1.754, 1.754, 8.163], total: 111_309 } : { power: 0, is_valid: true }],
      temperature: 56.87,
      overtemperature: false,
      uptime: 1_394_132,
    };
  }
}
