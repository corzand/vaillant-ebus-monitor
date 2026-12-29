import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { decodeFrame35, encodeFrame35, sessionKey } from '../../src/tuya/protocol35.ts';

/**
 * A Tuya 3.5 power strip on localhost, for tests: the handshake, the state from memory, the refresh
 * that measures again, and the switches. It records what each request named, so tests can prove that
 * nothing but the pump's outlet is ever switched.
 */
export class FakeStrip {
  readonly key: Buffer;
  readonly switches: Record<string, boolean> = { '1': true, '2': false, '3': false };
  /** What the meter would measure now: dp 18 mA, 19 in 0.1 W, 20 in 0.1 V. */
  live: Record<string, number> = { '18': 2095, '19': 4372, '20': 2290 };
  /** What it last reported, which is all a state request answers with. */
  reported: Record<string, number> = { '18': 0, '19': 0, '20': 2290 };
  mode: 'answer' | 'silent' | 'close' | 'refuse' = 'answer';
  /** Whether a switch command is answered with the new state too, or only acknowledged. */
  reportsSwitch = true;
  readonly requests: { cmd: number; json: unknown }[] = [];
  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();

  constructor(key = '0123456789abcdef') {
    this.key = Buffer.from(key);
  }

  async start(port = 0): Promise<number> {
    this.server = createServer((socket) => this.serve(socket));
    await new Promise<void>((resolve) => this.server!.listen(port, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => {});
    if (this.mode === 'close') return void socket.destroy();
    const nonce = randomBytes(16);
    let clientNonce: Buffer = Buffer.alloc(16);
    let key = this.key;
    let buffer: Buffer = Buffer.alloc(0);
    const send = (cmd: number, body: Buffer | string) => socket.write(encodeFrame35(key, 1, cmd, Buffer.from(body)));
    const ok = Buffer.alloc(4);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        for (let next = decodeFrame35(key, buffer); next; next = decodeFrame35(key, buffer)) {
          buffer = next.rest;
          const { cmd, plain } = next.frame;
          if (this.mode === 'silent') continue;
          if (cmd === 0x03) {
            clientNonce = Buffer.from(plain);
            send(0x04, Buffer.concat([ok, nonce, createHmac('sha256', this.key).update(plain).digest()]));
            continue;
          }
          if (cmd === 0x05) {
            if (!plain.equals(createHmac('sha256', this.key).update(nonce).digest())) return void socket.destroy();
            key = sessionKey(this.key, clientNonce, nonce);
            continue;
          }
          const text = (plain.subarray(0, 3).toString() === '3.5' ? plain.subarray(15) : plain).toString();
          const json = JSON.parse(text) as { data?: { dps?: Record<string, boolean> } };
          this.requests.push({ cmd, json });
          if (this.mode === 'refuse') {
            send(cmd, Buffer.concat([Buffer.from([0, 0, 0, 1]), Buffer.from('data format error')]));
          } else if (cmd === 0x10) {
            send(cmd, Buffer.concat([ok, Buffer.from(JSON.stringify({ dps: { ...this.switches, '9': 0, ...this.reported, '38': 'memory' } }))]));
          } else if (cmd === 0x12) {
            const changed = Object.fromEntries(Object.entries(this.live).filter(([dp, v]) => this.reported[dp] !== v));
            this.reported = { ...this.live };
            if (Object.keys(changed).length > 0) this.push(send, changed);
            send(cmd, ok);
          } else if (cmd === 0x0d) {
            const dps = json.data?.dps ?? {};
            Object.assign(this.switches, dps);
            send(cmd, ok);
            if (this.reportsSwitch) this.push(send, dps);
          }
        }
      } catch {
        // A frame this strip cannot open (wrong key): it hangs up, as the real one does.
        socket.destroy();
      }
    });
  }

  private push(send: (cmd: number, body: Buffer | string) => void, dps: Record<string, unknown>): void {
    send(0x08, Buffer.concat([Buffer.alloc(4), Buffer.from('3.5'), Buffer.alloc(12), Buffer.from(JSON.stringify({ protocol: 4, t: 1, data: { dps } }))]));
  }
}
