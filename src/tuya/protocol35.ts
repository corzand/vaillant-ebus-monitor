import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/**
 * The parts of the Tuya local protocol 3.5 needed to read a power strip and to switch one outlet of it.
 * The device id is never sent: the local key alone opens the session.
 *
 * Frame: 00006699 | 0000 | seq | cmd | length | iv (12) | AES-128-GCM payload | tag (16) | 00009966,
 * where length counts iv + payload + tag, and the header after the prefix is authenticated.
 * Each connection starts with a handshake that gives it its own session key.
 */

const PREFIX = 0x00006699;
const SUFFIX = 0x00009966;
const HEADER = 18;
const IV = 12;
const TAG = 16;

export const CMD35_HELLO = 0x03;
export const CMD35_HELLO_ANSWER = 0x04;
export const CMD35_HELLO_DONE = 0x05;
export const CMD35_STATUS = 0x08;
export const CMD35_CONTROL = 0x0d;
/** Asks for every data point, names none and sets none. */
export const CMD35_QUERY = 0x10;
/** Asks the device to measure again the data points it names; it sets none. */
export const CMD35_REFRESH = 0x12;
/** The refresh of current, power and voltage, "ro" in the product model: the only data points ever named besides the pump's switch. */
export const REFRESH_BODY: Buffer = Buffer.from(JSON.stringify({ dpId: [18, 19, 20] }));

export interface Frame35 {
  seq: number;
  cmd: number;
  plain: Buffer;
}

export function encodeFrame35(key: Buffer, seq: number, cmd: number, plain: Buffer): Buffer {
  const head = Buffer.alloc(HEADER);
  head.writeUInt32BE(PREFIX, 0);
  head.writeUInt32BE(seq, 6);
  head.writeUInt32BE(cmd, 10);
  head.writeUInt32BE(IV + plain.length + TAG, 14);
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-128-gcm', key, iv);
  cipher.setAAD(head.subarray(4));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  const suffix = Buffer.alloc(4);
  suffix.writeUInt32BE(SUFFIX, 0);
  return Buffer.concat([head, iv, body, cipher.getAuthTag(), suffix]);
}

/**
 * The first whole frame of `buffer`, opened with `key`, and the bytes after it; null while it is
 * incomplete. One at a time, because the key changes during the handshake. A frame with a wrong prefix,
 * suffix or tag throws: the stream is out of step, or the key is wrong.
 */
export function decodeFrame35(key: Buffer, buffer: Buffer): { frame: Frame35; rest: Buffer } | null {
  if (buffer.length < HEADER) return null;
  if (buffer.readUInt32BE(0) !== PREFIX) throw new Error('Tuya 3.5 frame: bad prefix');
  const length = buffer.readUInt32BE(14);
  if (length < IV + TAG || length > 4096) throw new Error(`Tuya 3.5 frame: bad length ${length}`);
  const end = HEADER + length;
  if (buffer.length < end + 4) return null;
  if (buffer.readUInt32BE(end) !== SUFFIX) throw new Error('Tuya 3.5 frame: bad suffix');
  const decipher = createDecipheriv('aes-128-gcm', key, buffer.subarray(HEADER, HEADER + IV));
  decipher.setAAD(buffer.subarray(4, HEADER));
  decipher.setAuthTag(buffer.subarray(end - TAG, end));
  let plain: Buffer;
  try {
    plain = Buffer.concat([decipher.update(buffer.subarray(HEADER + IV, end - TAG)), decipher.final()]);
  } catch {
    throw new Error('Tuya 3.5 frame: bad tag (wrong local key?)');
  }
  return { frame: { seq: buffer.readUInt32BE(6), cmd: buffer.readUInt32BE(10), plain }, rest: buffer.subarray(end + 4) };
}

const hmac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest();

/** The device's half of the handshake: its nonce, once its proof that it knows the key has been checked. */
export function openHelloAnswer(key: Buffer, localNonce: Buffer, plain: Buffer): Buffer {
  // A return code may come first.
  const body = plain.length === 52 ? plain.subarray(4) : plain;
  if (body.length !== 48 || !body.subarray(16).equals(hmac(key, localNonce))) throw new Error('Tuya 3.5 handshake refused (wrong local key?)');
  return body.subarray(0, 16);
}

export function helloDone(key: Buffer, remoteNonce: Buffer): Buffer {
  return hmac(key, remoteNonce);
}

export function sessionKey(key: Buffer, localNonce: Buffer, remoteNonce: Buffer): Buffer {
  const mixed = Buffer.from(localNonce.map((b, i) => b ^ remoteNonce[i]!));
  const cipher = createCipheriv('aes-128-gcm', key, localNonce.subarray(0, IV));
  return Buffer.concat([cipher.update(mixed), cipher.final()]);
}

export interface Body35 {
  /** Return code of an answer; null in the frames the device sends by itself. */
  retcode: number | null;
  /** The data points the frame carries, if any. */
  dps: Record<string, unknown> | null;
}

/** The content of a frame: a return code, a "3.5" header and JSON, each of them optional. */
export function openBody35(plain: Buffer): Body35 {
  let rest = plain;
  let retcode: number | null = null;
  if (rest.length >= 4 && rest[0] === 0) {
    retcode = rest.readUInt32BE(0);
    rest = rest.subarray(4);
  }
  if (rest.subarray(0, 3).toString() === '3.5') rest = rest.subarray(15);
  if (rest[0] !== 0x7b) return { retcode, dps: null };
  const json = JSON.parse(rest.toString('utf8')) as { dps?: Record<string, unknown>; data?: { dps?: Record<string, unknown> } };
  return { retcode, dps: json.dps ?? json.data?.dps ?? null };
}

/** An outlet of the strip: its number is also the data point of its switch. */
export type Outlet = 1 | 2 | 3;

/** The switch command: sets the switch of one outlet and names nothing else. */
export function outletSwitchBody(outlet: Outlet, on: boolean, now: number): Buffer {
  if (outlet !== 1 && outlet !== 2 && outlet !== 3) throw new Error(`Refused: no outlet ${String(outlet)}`);
  if (typeof on !== 'boolean') throw new Error('Refused: the switch takes true or false');
  const json = JSON.stringify({ protocol: 5, t: now, data: { dps: { [String(outlet)]: on } } });
  return Buffer.concat([Buffer.from('3.5'), Buffer.alloc(12), Buffer.from(json)]);
}
