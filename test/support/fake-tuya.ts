import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { CMD_STATUS, crc32, decrypt, encodeFrame, encrypt } from '../../src/tuya/protocol.ts';

/**
 * A Tuya 3.3 power-monitoring plug on localhost, for tests and `npm run dev`. It answers the
 * CONTROL_NEW read request with a status frame, and records the data points each request named,
 * so tests can prove that nothing but the read-only ones ever reaches a plug.
 */
export class FakeTuyaPlug {
  readonly key: Buffer;
  readonly deviceId: string;
  /** Values as the plug reports them: dp 18 mA, 19 in 0.1 W, 20 in 0.1 V. */
  dps: Record<string, number> = { '18': 2281, '19': 4858, '20': 2339 };
  /** 'answer' as a plug does; 'silent' never answers; 'close' hangs up at once. */
  mode: 'answer' | 'silent' | 'close' = 'answer';
  /** The switch (dp 1), set by CONTROL. */
  switchOn = false;
  /** Whether a CONTROL is answered with a status frame too, or only acknowledged. */
  reportsSwitch = true;
  /** Data points named by each request received. */
  readonly requests: { cmd: number; dps: string[]; values: unknown[] }[] = [];
  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();

  constructor(key = '0123456789abcdef', deviceId = 'bf00000000000000000abc') {
    this.key = Buffer.from(key);
    this.deviceId = deviceId;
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
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 16 && buffer.length >= 16 + buffer.readUInt32BE(12)) {
        const length = buffer.readUInt32BE(12);
        const frame = buffer.subarray(0, 16 + length);
        buffer = buffer.subarray(16 + length);
        if (frame.readUInt32BE(16 + length - 8) !== crc32(frame.subarray(0, 16 + length - 8))) throw new Error('fake plug: bad checksum');
        const cmd = frame.readUInt32BE(8);
        let payload = frame.subarray(16, 16 + length - 8);
        if (payload.subarray(0, 3).toString() === '3.3') payload = payload.subarray(15);
        const body = JSON.parse(decrypt(this.key, payload).toString()) as { devId?: string; dps?: Record<string, unknown> };
        this.requests.push({ cmd, dps: Object.keys(body.dps ?? {}), values: Object.values(body.dps ?? {}) });
        if (this.mode === 'silent' || body.devId !== this.deviceId) continue;
        if (cmd === 0x07) {
          // CONTROL: sets the data points it names, as a plug does (the pump draws 7.5 W when on).
          for (const [dp, value] of Object.entries(body.dps ?? {})) {
            if (dp === '1' && typeof value === 'boolean') {
              this.switchOn = value;
              this.dps['19'] = value ? 75 : 0;
            }
          }
          socket.write(encodeFrame(1, cmd, retcode(0)));
          if (this.reportsSwitch) {
            const status = { dps: { '1': this.switchOn }, t: Math.floor(Date.now() / 1000) };
            const enc = Buffer.concat([Buffer.from('3.3'), Buffer.alloc(12), encrypt(this.key, Buffer.from(JSON.stringify(status)))]);
            socket.write(encodeFrame(0, CMD_STATUS, Buffer.concat([retcode(0), enc])));
          }
          continue;
        }
        const asked = Object.keys(body.dps ?? {});
        const status = { dps: Object.fromEntries(asked.filter((dp) => dp in this.dps).map((dp) => [dp, this.dps[dp]])), t: Math.floor(Date.now() / 1000) };
        const encrypted = Buffer.concat([Buffer.from('3.3'), Buffer.alloc(12), encrypt(this.key, Buffer.from(JSON.stringify(status)))]);
        socket.write(encodeFrame(0, CMD_STATUS, Buffer.concat([retcode(0), encrypted])));
        socket.write(encodeFrame(1, cmd, retcode(0)));
      }
    });
  }
}

function retcode(code: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(code, 0);
  return b;
}
