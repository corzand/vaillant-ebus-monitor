import { createCipheriv, createDecipheriv, createECDH, createHash, ECDH, timingSafeEqual } from 'node:crypto';

/**
 * What the Pyronix app and a panel say to each other through PyronixCloud: the cloud's small tagged messages,
 * then frames encrypted between the app and the panel (ECDH P-256, AES-128-CFB). Not an official API.
 * Nothing here is ever logged: the messages hold the app password, and the errors say no more than what failed.
 *
 * Ported from aiopyronix 0.1.1 (https://github.com/Herbertmt978/aiopyronix), MIT License:
 *
 * Copyright (c) 2026 Herbertmt978
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation
 * the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
 * to permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of
 * the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
 * THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
 * CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
 * IN THE SOFTWARE.
 */

export interface PyronixConfig {
  /** The panel's 8 characters, as in the app. */
  systemId: string;
  /** Set on the panel by the installer; at most 31 characters. */
  appPassword: string;
  /** The keypad code of the panel's user that the app logs in as. */
  userCode: string;
  /** How this client is called in PyronixCloud's list of devices. */
  deviceName: string;
  /** PyronixCloud, or a fake one on this computer. */
  url: string;
}

/**
 * `credentials`: refused by the cloud or the panel; `busy`: another app is connected; `notPolling`: the cloud
 * does not hear the panel, also for some 35 s after a session; `expired`: the panel's subscription;
 * `offline`: no connection, or it dropped; `protocol`: an answer that makes no sense.
 */
export type PyronixFailure = 'credentials' | 'busy' | 'notPolling' | 'expired' | 'offline' | 'protocol';

export class PyronixError extends Error {
  readonly kind: PyronixFailure;
  constructor(kind: PyronixFailure, message: string) {
    super(`Pyronix: ${message}`);
    this.kind = kind;
  }
}

const bad = (message: string): PyronixError => new PyronixError('protocol', message);

const sha16 = (...parts: Buffer[]): Buffer => createHash('sha256').update(Buffer.concat(parts)).digest().subarray(0, 16);

const BUFFER_LIMIT = 1_000_000;

/** Cuts what arrives into messages: one WebSocket text may hold a part of a frame, or several. */
export class FrameBuffer {
  private pending = '';

  feed(text: string): string[] {
    this.pending += text;
    if (this.pending.length > BUFFER_LIMIT) throw bad('too much data without an end');
    const out: string[] = [];
    for (;;) {
      this.pending = this.pending.trimStart();
      if (this.pending === '') return out;
      const close = this.pending.startsWith('(') ? ')' : '</e>';
      if (close === '</e>' && !'<e>'.startsWith(this.pending.slice(0, 3))) throw bad('unexpected text');
      const end = this.pending.indexOf(close);
      if (end < 0) return out;
      out.push(this.pending.slice(0, end + close.length));
      this.pending = this.pending.slice(end + close.length);
    }
  }
}

/** Base64 as the app writes it: a new line every 76 characters and at the end. */
export const wrap = (raw: Buffer): string => `(${raw.toString('base64').replace(/.{1,76}/g, '$&\n')})`;

export function unwrap(text: string): Buffer {
  const body = /^\(([A-Za-z0-9+/=\s]*)\)$/.exec(text)?.[1];
  if (body === undefined) throw bad('unexpected frame');
  return Buffer.from(body, 'base64');
}

/** The app's own identity, which the cloud expects. */
const APP = '<l>6.03.001</l><t>16</t><m>Android</m><v>14</v><c>Wifi</c><lang>uk</lang>';

/** One message to the cloud: ask for the panel, ask for what the cloud holds of it, connect to it. */
export function cloudMessage(config: PyronixConfig, kind: 'subscription' | 'password' | 'connect', plain = false): string {
  const { systemId, appPassword, deviceName } = config;
  const what = kind === 'connect' ? `<a>${systemId}</a><b>${deviceName}</b><z>${appPassword}</z>` : kind === 'subscription' ? `<w>${systemId}</w>` : `<j>${systemId}</j>`;
  // Always the same for a panel: an alarm company that approves each new device approves this one once.
  const deviceId = createHash('sha256').update(`vaillant-ebus-monitor ${systemId}`).digest('hex').slice(0, 16);
  // No push messages: the phone's app keeps its own.
  const text = `<p><n>${deviceName}</n><u>none</u>${what}<i>${deviceId}</i>${APP}</p>`;
  return plain ? `(${text})` : wrap(Buffer.from(text, 'utf8'));
}

/** The letter of a cloud's reply; null for a panel's frame. Its data is dropped: it may be the app password. */
export const cloudReply = (text: string): string | null => (text.startsWith('<e>') ? text.charAt(3) : null);

const FAILURES: Record<string, PyronixError> = {
  a: new PyronixError('credentials', 'the cloud denied the access'),
  b: new PyronixError('busy', 'the panel is busy with another session'),
  n: new PyronixError('notPolling', 'the cloud does not hear the panel'),
  i: new PyronixError('expired', 'the subscription of the panel has expired'),
};
export const cloudFailure = (letter: string): PyronixError => FAILURES[letter] ?? bad('unknown reply of the cloud');

/** The key that the app password and the panel's ID make, mixed into every session's. */
export const fixedKey = (appPassword: string, systemId: string): Buffer => sha16(Buffer.from(`${appPassword}\0${systemId}`, 'utf8'));

const HEADER = 5;
const CHECK = 16;
const isEncrypted = (type: string): boolean => 'DEGdeg'.includes(type);

/** The frame's own start for the cipher: its type, length and number, encrypted. */
function startOf(key: Buffer, type: number, length: number, sequence: number): Buffer {
  const seed = Buffer.alloc(16);
  seed.writeUInt32LE(type, 0);
  seed.writeUInt32LE(length, 4);
  seed.writeUInt32LE(sequence, 8);
  return createCipheriv('aes-128-ecb', key, null).update(seed);
}

/** One side of a session: numbers, checks, encrypts and decrypts its frames. The app's types are capitals, the panel's small letters. */
export class FrameCodec {
  key: Buffer | null = null;
  private sent = 0;
  private received = 0;

  frame(type: string, body: Buffer = Buffer.alloc(0)): string {
    this.sent += 1;
    const head = Buffer.alloc(HEADER);
    head.write(type, 0, 'ascii');
    head.writeUInt16LE(this.sent & 0xffff, 1);
    head.writeUInt16LE(body.length, 3);
    let tail = Buffer.concat([body, sha16(head, body)]);
    if (isEncrypted(type)) {
      if (!this.key) throw bad('no session key yet');
      tail = createCipheriv('aes-128-cfb', this.key, startOf(this.key, head[0]!, body.length, this.sent)).update(tail);
    }
    return wrap(Buffer.concat([head, tail]));
  }

  open(text: string): { type: string; body: Buffer } {
    const raw = unwrap(text);
    if (raw.length < HEADER + CHECK || raw.readUInt16LE(3) !== raw.length - HEADER - CHECK) throw bad('broken frame');
    const head = raw.subarray(0, HEADER);
    const type = String.fromCharCode(head[0]!);
    const step = (head.readUInt16LE(1) - this.received) & 0xffff;
    if (step < 1 || step > 127) throw bad('frame out of order');
    const sequence = this.received + step;
    let tail = raw.subarray(HEADER);
    if (isEncrypted(type)) {
      if (!this.key) throw bad('encrypted frame without a session key');
      tail = createDecipheriv('aes-128-cfb', this.key, startOf(this.key, head[0]!, tail.length - CHECK, sequence)).update(tail);
    }
    const body = tail.subarray(0, -CHECK);
    if (!timingSafeEqual(tail.subarray(-CHECK), sha16(head, body))) throw new PyronixError(isEncrypted(type) && this.received < 4 ? 'credentials' : 'protocol', 'a frame that does not check');
    this.received = sequence;
    return { type, body };
  }
}

export const newKeys = (): ECDH => {
  const keys = createECDH('prime256v1');
  keys.generateKeys();
  return keys;
};

export const sessionKey = (fixed: Buffer, shared: Buffer, extra: Buffer): Buffer => sha16(fixed, shared, extra);

/** The app's side of the key exchange: the panel says who it is, then both send a public key. */
export class Handshake {
  private readonly config: PyronixConfig;
  private readonly codec: FrameCodec;
  private keys: ECDH | null = null;
  private extra: Buffer = Buffer.alloc(0);

  constructor(config: PyronixConfig, codec: FrameCodec) {
    this.config = config;
    this.codec = codec;
  }

  start(): string {
    return this.codec.frame('A');
  }

  /** The answer to a frame of the panel; null when the session key is ready. */
  next(text: string): string | null {
    const { type, body } = this.codec.open(text);
    if (!this.keys) {
      if (type !== 'a' || body.length < 10 || body.toString('latin1', 2, 10) !== this.config.systemId) throw bad('another panel answered');
      if (body[1]! & 0x80) this.extra = Buffer.from(body.subarray(10, 10 + Math.min(Math.max(body.length - 21, 0), 4)));
      this.keys = newKeys();
      return this.codec.frame('B', Buffer.concat([Buffer.of(1), this.keys.getPublicKey()]));
    }
    if (type !== 'b' || (body.length !== 34 && body.length !== 66)) throw bad('the panel refused the key exchange');
    let shared: Buffer;
    try {
      shared = this.keys.computeSecret(body.subarray(1));
    } catch {
      throw bad('the panel sent a key that is not one');
    }
    this.codec.key = sessionKey(fixedKey(this.config.appPassword, this.config.systemId), shared, this.extra);
    return null;
  }
}
