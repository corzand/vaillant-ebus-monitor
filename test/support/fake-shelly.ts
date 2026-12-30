import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A first-generation Shelly 1PM on localhost, for tests and `npm run dev`: answers `GET /status` and
 * records every request, so tests can prove that nothing but the status is ever asked. It also takes the
 * relay commands of src/shelly/switch.ts, with their timer, for the radiator routine.
 */
export class FakeShelly {
  on = true;
  powerW = 1.76;
  /** 'answer' as the device does; 'silent' never answers; 'error' says 500. */
  mode: 'answer' | 'silent' | 'error' = 'answer';
  /** False: a Shelly 1, whose meter is always 0 W and has no energy counter. */
  hasMeter = true;
  /** Seconds left on the timer of the last "on" (null: no timer); it never runs out by itself here. */
  timerSec: number | null = null;
  /** False: a device that ignores `timer`. */
  hasTimers = true;
  /** False: a relay that does not move. */
  obeys = true;
  readonly requests: string[] = [];
  private server: Server | null = null;

  async start(port = 0): Promise<number> {
    this.server = createServer((req, res) => {
      this.requests.push(`${req.method} ${req.url}`);
      if (this.mode === 'silent') return;
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (this.mode === 'answer' && this.obeys && url.pathname === '/relay/0') this.turn(url.searchParams);
      res.writeHead(this.mode === 'error' ? 500 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(url.pathname === '/relay/0' ? this.relay() : this.status()));
    });
    await new Promise<void>((resolve) => this.server!.listen(port, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  private turn(params: URLSearchParams): void {
    const turn = params.get('turn');
    if (turn !== 'on' && turn !== 'off') return;
    this.on = turn === 'on';
    this.timerSec = this.on && this.hasTimers && params.has('timer') ? Number(params.get('timer')) : null;
  }

  private relay(): object {
    return { ison: this.on, has_timer: this.timerSec !== null, timer_started: 0, timer_duration: this.timerSec ?? 0, timer_remaining: this.timerSec ?? 0, overpower: false, source: 'http' };
  }

  private status(): unknown {
    return {
      relays: [this.relay()],
      meters: [this.hasMeter ? { power: this.powerW, overpower: 0, is_valid: true, timestamp: 1_798_385_793, counters: [1.754, 1.754, 8.163], total: 111_309 } : { power: 0, is_valid: true }],
      temperature: 56.87,
      overtemperature: false,
      uptime: 1_394_132,
    };
  }
}
