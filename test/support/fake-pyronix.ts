import { createCipheriv, createECDH, createHash, type ECDH } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

const sha16 = (...parts: (Buffer | string)[]): Buffer => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest().subarray(0, 16);
};

/** AES-CFB written out block by block, as the phone's app does it: not with the function that the code under test uses. */
function crypt(key: Buffer, head: Buffer, sequence: number, input: Buffer, decrypt: boolean): Buffer {
  const ecb = (block: Buffer): Buffer => createCipheriv('aes-128-ecb', key, null).update(block);
  const nonce = Buffer.alloc(16);
  nonce.writeUInt32LE(head[0]!, 0);
  nonce.writeUInt32LE(input.length - 16, 4);
  nonce.writeUInt32LE(sequence, 8);
  let register = ecb(nonce);
  const out = Buffer.alloc(input.length);
  for (let i = 0; i < input.length; i += 16) {
    const pad = ecb(register);
    for (let j = i; j < Math.min(i + 16, input.length); j++) out[j] = input[j]! ^ pad[j - i]!;
    register = Buffer.from((decrypt ? input : out).subarray(i, i + 16));
  }
  return out;
}

export interface FakeArea { R: number; C: string; N: string; V: number; faults?: string[] }
export interface FakeInput { R: number; N: string; L?: string; V: number; B?: number; areas: number[] }

/**
 * PyronixCloud and the panel behind it, on localhost over plain WebSocket, for tests and `npm run dev`. It takes one
 * session at a time and records what each one sent to the panel, decrypted.
 */
export class FakePyronix {
  readonly systemId = 'ABCD2345';
  readonly appPassword = 'installer-pw';
  readonly userCode = '4826';
  readonly areas: FakeArea[] = [
    { R: 0, C: 'A', N: 'Casa  ', V: 0 },
    { R: 1, C: 'B', N: 'Garage', V: 1 },
    { R: 2, C: 'C', N: 'Area C', V: 4 },
  ];
  readonly inputs: FakeInput[] = [
    { R: 0, N: 'Porta ingresso', L: ' ', V: 0, areas: [0] },
    { R: 1, N: 'Finestra', L: 'Studio', V: 0, areas: [0] },
    { R: 2, N: 'Ingr. 03', L: 'Basculante', V: 0, B: 1, areas: [1] },
  ];
  readonly outputs = [{ R: 0, N: 'Cancello', T: 'Impulsiva', V: '1', P: 3, S: '0', E: 1 }];
  readonly faults: string[] = [];
  /** What the user of the code may do. */
  readonly mayUnset = [0];
  /** How long an area counts down before it is set. */
  exitMs = 30;
  /** What the panel makes of the next command: null = it takes it. */
  trick: 'silent' | 'drop' | 'cancel' | null = null;
  /** What each session sent to the panel, decrypted: the login, heartbeats, and anything else. */
  readonly sent: Buffer[] = [];
  sessions = 0;
  goodbyes = 0;
  /** The cloud's next answers to a request to connect, instead of "the panel is there": a letter each. */
  readonly refusals: string[] = [];
  private server: Server | null = null;
  private current: FakeSession | null = null;

  async start(port = 0): Promise<string> {
    this.server = createServer();
    this.server.on('upgrade', (req, socket) => {
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      const session = new FakeSession(this, socket);
      socket.on('close', () => {
        if (this.current === session) this.current = null;
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(port, '127.0.0.1', resolve));
    return `ws://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.drop();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  get connected(): boolean {
    return this.current !== null;
  }

  take(session: FakeSession): boolean {
    if (this.current) return false;
    this.current = session;
    this.sessions += 1;
    return true;
  }

  /** The cloud cuts the connection without a word. */
  drop(): void {
    this.current?.socket.destroy();
    this.current = null;
  }

  heartbeat(): void {
    this.current?.text(' ');
  }

  /** An input opens or closes: the panel says so, and says whether its areas can still be set. */
  move(id: number, state: number): void {
    const input = this.inputs.find((i) => i.R === id)!;
    input.V = state;
    for (const area of this.areas.filter((a) => input.areas.includes(a.R) && (a.V === 0 || a.V === 5))) {
      area.faults = this.inputs.filter((i) => i.V !== 0 && i.areas.includes(area.R)).map((i) => `${i.N} Open`);
      area.V = area.faults.length > 0 ? 5 : 0;
      this.current?.say(this.areaDoc([area], 0));
    }
    this.current?.say(this.inputDoc([input], 0));
  }

  /** A command: 0x2D sets areas, with 0x80 also if something is open, and 0x2F unsets them. */
  command(payload: Buffer): void {
    const [code, count, ...ids] = payload;
    if (code !== 0x2d && code !== 0x2f) return;
    const { trick } = this;
    this.trick = null;
    if (trick === 'silent') return;
    if (trick === 'drop') return this.drop();
    const areas = this.areas.filter((a) => ids.includes(a.R));
    if (ids.length !== (count! & 0x7f) || areas.length !== ids.length) return;
    // One document for each area, as a panel may do.
    for (const area of areas) {
      const inputs = this.inputs.filter((i) => i.areas.includes(area.R));
      if (code === 0x2f) {
        for (const i of inputs) i.B = 0;
        area.faults = inputs.filter((i) => i.V !== 0).map((i) => `${i.N} Open`);
        area.V = area.faults.length > 0 ? 5 : 0;
      } else if (trick === 'cancel') {
        area.V = 6;
      } else if (area.V === 0 || area.V === 6 || (area.V === 5 && count! & 0x80)) {
        for (const i of inputs) if (i.V !== 0) i.B = 1;
        area.faults = [];
        area.V = 3;
        setTimeout(() => {
          if (area.V !== 3) return;
          area.V = 1;
          this.current?.say(this.areaDoc([area], 0));
        }, this.exitMs).unref();
      }
      this.current?.say(this.areaDoc([area], 0));
      this.current?.say(this.inputDoc(inputs, 0));
    }
  }

  documents(): object[] {
    return [
      { type: 'panel', Panel: 'X', SiteName: ' ', Areas: 6, Inputs: 66, Outputs: 30, VersionHi: 10, VersionLo: 25, Options: 1 },
      { type: 'applevel', level: 1 },
      this.areaDoc(this.areas.slice(0, 2), 1),
      this.areaDoc(this.areas.slice(2), 1),
      { type: 'fault', Faults: this.faults.length, Detail: this.faults.map((I) => ({ I })) },
      this.inputDoc(this.inputs, 1),
      { type: 'output', isnew: 1, Outputs: 1, Detail: this.outputs },
      { type: 'user', U: 'Casa', SetAreas: { Q: 2, R: [0, 1] }, UnsetAreas: { Q: this.mayUnset.length, R: this.mayUnset } },
    ];
  }

  private areaDoc(areas: FakeArea[], isnew: number): object {
    return { type: 'area', isnew, Areas: areas.length, SetType: 'Area', Detail: areas.map(({ faults, ...a }) => ({ ...a, S: '', Faults: faults?.length ? { Q: faults.length, List: faults.map((I) => ({ I })) } : { Q: 0 } })) };
  }

  private inputDoc(inputs: FakeInput[], isnew: number): object {
    return { type: 'input', isnew, Inputs: inputs.length, Detail: inputs.map(({ areas, ...i }) => ({ B: 0, O: 1, T: 'Intruder', ...i, A: { Q: areas.length, R: areas } })) };
  }
}

/** One WebSocket to the cloud and, once it has answered, to the panel. */
class FakeSession {
  readonly socket: Duplex;
  private readonly fake: FakePyronix;
  private raw = Buffer.alloc(0);
  private keys: ECDH = createECDH('prime256v1');
  private key: Buffer | null = null;
  private loggedIn = false;
  private sent = 0;

  constructor(fake: FakePyronix, socket: Duplex) {
    this.fake = fake;
    this.socket = socket;
    socket.on('data', (chunk: Buffer) => this.read(chunk));
    socket.on('error', () => {});
  }

  /** One unmasked text message. */
  text(message: string): void {
    const body = Buffer.from(message, 'utf8');
    const head = body.length < 126 ? Buffer.of(0x81, body.length) : Buffer.of(0x81, 126, body.length >> 8, body.length & 0xff);
    this.socket.write(Buffer.concat([head, body]));
  }

  say(doc: object): void {
    if (this.loggedIn) this.frame('d', Buffer.from(JSON.stringify(doc), 'utf8'));
  }

  private read(chunk: Buffer): void {
    this.raw = Buffer.concat([this.raw, chunk]);
    for (;;) {
      if (this.raw.length < 6) return;
      const long = (this.raw[1]! & 0x7f) === 126;
      const start = long ? 8 : 6;
      const length = long ? this.raw.readUInt16BE(2) : this.raw[1]! & 0x7f;
      if (this.raw.length < start + length) return;
      const mask = this.raw.subarray(start - 4, start);
      const body = Buffer.from(this.raw.subarray(start, start + length).map((b, i) => b ^ mask[i % 4]!));
      const code = this.raw[0]! & 0x0f;
      this.raw = this.raw.subarray(start + length);
      if (code === 8) {
        this.socket.end(Buffer.of(0x88, 0));
        return;
      }
      this.receive(body.toString('utf8'));
    }
  }

  private receive(message: string): void {
    const inside = message.slice(1, -1);
    if (inside.startsWith('<p>')) return;
    const raw = Buffer.from(inside, 'base64');
    if (raw.toString('utf8').startsWith('<p>')) return this.cloud(raw.toString('utf8'));
    this.panel(raw);
  }

  private cloud(xml: string): void {
    const tag = (t: string): string | undefined => new RegExp(`<${t}>(.*?)</${t}>`).exec(xml)?.[1];
    if (tag('w')) return this.text('<e>w ok</e>');
    if (tag('j')) return this.text('<e>j </e>');
    const refusal = this.fake.refusals.shift();
    if (refusal) return this.text(`<e>${refusal} </e>`);
    if (tag('a') !== this.fake.systemId) return this.text('<e>n </e>');
    this.text(this.fake.take(this) ? '<e>u</e>' : '<e>b </e>');
  }

  private panel(raw: Buffer): void {
    const type = String.fromCharCode(raw[0]!);
    if (type === 'A') return this.frame('a', Buffer.concat([Buffer.of(0, 0x83), Buffer.from(this.fake.systemId), Buffer.of(1, 2), Buffer.alloc(11)]));
    if (type === 'B') {
      this.keys.generateKeys();
      const shared = this.keys.computeSecret(raw.subarray(6, 71));
      // A compressed key, as some panels send.
      this.frame('b', Buffer.concat([Buffer.of(1), this.keys.getPublicKey(null, 'compressed')]));
      this.key = sha16(sha16(`${this.fake.appPassword}\0${this.fake.systemId}`), shared, Buffer.of(1, 2));
      return;
    }
    const plain = crypt(this.key!, raw.subarray(0, 5), raw.readUInt16LE(1), raw.subarray(5), true);
    const body = plain.subarray(0, -16);
    if (!plain.subarray(-16).equals(sha16(raw.subarray(0, 5), body))) return this.frame('c', raw.subarray(0, 5));
    if (type === 'E') {
      this.fake.goodbyes += 1;
      return;
    }
    this.fake.sent.push(body);
    if (this.loggedIn) return this.fake.command(body);
    if (body.toString() !== `,${this.fake.userCode}\n`) return this.frame('e', Buffer.alloc(0));
    this.loggedIn = true;
    // The cloud does not keep frames and messages together: two in one, and one cut in two.
    const all = this.fake.documents().map((d) => this.build('d', Buffer.from(JSON.stringify(d), 'utf8'))).join('');
    for (let i = 0; i < all.length; i += 700) this.text(all.slice(i, i + 700));
  }

  private frame(type: string, body: Buffer): void {
    this.text(this.build(type, body));
  }

  private build(type: string, body: Buffer): string {
    this.sent += 1;
    const head = Buffer.from([type.charCodeAt(0), this.sent & 0xff, this.sent >> 8, body.length & 0xff, body.length >> 8]);
    const tail = Buffer.concat([body, sha16(head, body)]);
    return ` (${Buffer.concat([head, 'de'.includes(type) ? crypt(this.key!, head, this.sent, tail, false) : tail]).toString('base64')})`;
  }
}
