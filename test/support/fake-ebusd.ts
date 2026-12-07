import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Minimal stand-in for the ebusd HTTP JSON API (`GET /data/<circuit>/<message>`), for tests and development.
 * - `ok`:    answers with the configured values (unknown messages: no circuit in the answer, like ebusd)
 * - `error`: HTTP 500 on every request
 * - `hang`:  never answers (client timeout)
 * `silence()` makes a device stop answering for a number of requests: ebusd then answers 200
 * without the circuit, exactly as for an unknown message (seen on the real bus, 16 Nov 2026).
 */
export class FakeEbusd {
  mode: 'ok' | 'error' | 'hang' = 'ok';
  /** `global.signal` in the answers: false = ebusd running but no signal on the bus. */
  signal = true;
  readonly requests: { method: string; url: string }[] = [];
  private readonly server: Server;
  private readonly messages = new Map<string, Record<string, unknown>>();
  private readonly silent = new Map<string, number>();

  constructor() {
    this.server = createServer((req, res) => this.handle(req, res));
  }

  async start(port = 0): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(port, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  set(circuit: string, message: string, fields: Record<string, unknown>): void {
    this.messages.set(`${circuit}/${message}`, fields);
  }

  remove(circuit: string, message: string): void {
    this.messages.delete(`${circuit}/${message}`);
  }

  /** The device of `circuit` does not answer the next `requests` requests addressed to it. */
  silence(circuit: string, requests: number): void {
    this.silent.set(circuit, requests);
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    this.requests.push({ method: req.method ?? '', url: req.url ?? '' });
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    if (this.mode === 'hang') return;
    if (this.mode === 'error') {
      res.writeHead(500).end();
      return;
    }
    const match = /^\/data\/([^/]+)\/([^/?]+)/.exec(req.url ?? '');
    const circuit = match ? decodeURIComponent(match[1]!) : '';
    const message = match ? decodeURIComponent(match[2]!) : '';
    const fields = this.messages.get(`${circuit}/${message}`);
    const body: Record<string, unknown> = { global: { version: 'fake-ebusd', signal: this.signal } };
    const silentFor = this.silent.get(circuit) ?? 0;
    if (silentFor > 0) this.silent.set(circuit, silentFor - 1);
    if (fields && this.signal && silentFor === 0) {
      body[circuit] = {
        messages: {
          [message]: {
            name: message,
            lastup: Math.floor(Date.now() / 1000),
            fields: Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, { value }])),
          },
        },
      };
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  }
}

/** Controllable clocks for TimeKeeper tests: wall clock and monotonic clock move independently. */
export class FakeClocks {
  wallMs: number;
  monoMs = 1_000;
  synced = true;

  constructor(wallMs: number) {
    this.wallMs = wallMs;
  }

  advance(sec: number): void {
    this.wallMs += sec * 1000;
    this.monoMs += sec * 1000;
  }
}
