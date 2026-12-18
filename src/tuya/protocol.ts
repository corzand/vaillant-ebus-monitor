import { createCipheriv, createDecipheriv } from 'node:crypto';

/**
 * The parts of the Tuya local protocol 3.3 needed to READ a power-monitoring plug (frames, AES-128-ECB,
 * the read request) and the one command this app may send: the switch of the hot-water recirculation
 * pump's plug (`switchRequest`, approved by the user on 18 December 2026 for that plug only).
 *
 * Frame: 000055aa | seq | cmd | length | [retcode, answers only] payload | crc32 | 0000aa55,
 * where length counts payload (+ retcode) + crc + suffix.
 */

const PREFIX = 0x000055aa;
const SUFFIX = 0x0000aa55;
/** Status frame the plug sends with the values. */
export const CMD_STATUS = 0x08;
export const CMD_HEARTBEAT = 0x09;
/**
 * "Control" command: on plugs with 22-character ids ("device22") it is also the only way to ask
 * for values, because DP_QUERY answers "json obj data unvalid". With null values for read-only
 * data points it changes nothing (verified on a Teckin SP22, 11 Dec 2026).
 */
const CMD_CONTROL_NEW = 0x0d;
/** "Control": sets data points. Used only by `switchRequest`. */
const CMD_CONTROL = 0x07;
const VERSION_HEADER = Buffer.concat([Buffer.from('3.3'), Buffer.alloc(12)]);

/**
 * The only data points this app ever names in a request: current (mA), power (0.1 W) and voltage
 * (0.1 V), all "ro" in the product model. Never 1 (switch), 9 (countdown: switches off after a
 * delay) or 17 (energy counter): the plug feeds a water heater that must not be switched off.
 */
export const READ_ONLY_DPS = ['18', '19', '20'] as const;

export interface Frame {
  seq: number;
  cmd: number;
  /** Present in answers from the plug. */
  retcode: number | null;
  payload: Buffer;
}

export function encrypt(key: Buffer, plain: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-ecb', key, null);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}

export function decrypt(key: Buffer, data: Buffer): Buffer {
  const decipher = createDecipheriv('aes-128-ecb', key, null);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

export function encodeFrame(seq: number, cmd: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(16);
  head.writeUInt32BE(PREFIX, 0);
  head.writeUInt32BE(seq, 4);
  head.writeUInt32BE(cmd, 8);
  head.writeUInt32BE(payload.length + 8, 12);
  const body = Buffer.concat([head, payload]);
  const tail = Buffer.alloc(8);
  tail.writeUInt32BE(crc32(body), 0);
  tail.writeUInt32BE(SUFFIX, 4);
  return Buffer.concat([body, tail]);
}

/**
 * Frames sent by the plug (with a return code) found in `buffer`, and the bytes of an incomplete
 * last frame. A frame with a wrong prefix, suffix or checksum throws: the stream is out of step.
 */
export function decodeFrames(buffer: Buffer): { frames: Frame[]; rest: Buffer } {
  const frames: Frame[] = [];
  let pos = 0;
  while (buffer.length - pos >= 16) {
    if (buffer.readUInt32BE(pos) !== PREFIX) throw new Error('Tuya frame: bad prefix');
    const length = buffer.readUInt32BE(pos + 12);
    if (length < 12 || length > 4096) throw new Error(`Tuya frame: bad length ${length}`);
    const end = pos + 16 + length;
    if (end > buffer.length) break;
    if (buffer.readUInt32BE(end - 4) !== SUFFIX) throw new Error('Tuya frame: bad suffix');
    if (buffer.readUInt32BE(end - 8) !== crc32(buffer.subarray(pos, end - 8))) throw new Error('Tuya frame: bad checksum');
    frames.push({
      seq: buffer.readUInt32BE(pos + 4),
      cmd: buffer.readUInt32BE(pos + 8),
      retcode: buffer.readUInt32BE(pos + 16),
      payload: buffer.subarray(pos + 20, end - 8),
    });
    pos = end;
  }
  return { frames, rest: buffer.subarray(pos) };
}

/** The JSON inside an encrypted payload, without the "3.3" version header that some frames carry. */
export function openPayload(key: Buffer, payload: Buffer): unknown {
  if (payload.length === 0) return null;
  const data = payload.subarray(0, 3).toString() === '3.3' ? payload.subarray(15) : payload;
  return JSON.parse(decrypt(key, data).toString('utf8'));
}

/**
 * The read request: CONTROL_NEW naming only READ_ONLY_DPS, each with a null value. Checked again
 * here because this is the one place where a wrong data point could reach the plug.
 */
export function readRequest(key: Buffer, deviceId: string, seq: number, now: number, dps: readonly string[] = READ_ONLY_DPS): Buffer {
  if (dps.length === 0 || dps.some((dp) => !(READ_ONLY_DPS as readonly string[]).includes(dp))) {
    throw new Error(`Refused: only the read-only data points ${READ_ONLY_DPS.join(', ')} may be requested, got ${dps.join(', ')}`);
  }
  const body = { devId: deviceId, uid: deviceId, t: String(now), dps: Object.fromEntries(dps.map((dp) => [dp, null])) };
  return encodeFrame(seq, CMD_CONTROL_NEW, Buffer.concat([VERSION_HEADER, encrypt(key, Buffer.from(JSON.stringify(body)))]));
}

/** The plug's switch. The only data point this app ever sets, and only on the recirculation pump's plug. */
export const SWITCH_DP = '1';

/**
 * The switch command: CONTROL setting data point 1 and nothing else. Which plug it goes to is decided
 * by the caller (src/control/recirc.ts), which only ever has the recirculation pump's plug.
 */
export function switchRequest(key: Buffer, deviceId: string, seq: number, now: number, on: boolean): Buffer {
  if (typeof on !== 'boolean') throw new Error('Refused: the switch takes true or false');
  const body = { devId: deviceId, uid: deviceId, t: String(now), dps: { [SWITCH_DP]: on } };
  return encodeFrame(seq, CMD_CONTROL, Buffer.concat([VERSION_HEADER, encrypt(key, Buffer.from(JSON.stringify(body)))]));
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
