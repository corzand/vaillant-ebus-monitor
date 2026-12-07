/**
 * Offline analysis of passively captured RS485 traffic (Eurotherm Smartcomfort bus).
 *
 * Everything here works on bytes that were already captured: nothing in this module (or in the
 * capture script) ever transmits on the bus. The goal is to find out whether the bus speaks
 * Modbus RTU and, if so, which registers the panel and the Smartbase exchange.
 */

// ---------------------------------------------------------------------------------------------
// Capture files (written by tools/rs485/capture.ps1)
// ---------------------------------------------------------------------------------------------

/** One serial read: time since the start of the capture (ms) and the bytes that arrived. */
export interface Chunk {
  t: number;
  bytes: Uint8Array;
}

export interface Capture {
  /** Header fields, e.g. baud=19200 parity=None. */
  meta: Record<string, string>;
  chunks: Chunk[];
  /** All bytes, in order. */
  bytes: Uint8Array;
  /** Arrival time (ms) of every byte: the time of the chunk it came in. */
  times: Float64Array;
  /** Serial errors reported by the driver (framing, parity, overrun), with their kind. */
  errors: { t: number; kind: string }[];
}

/**
 * Capture format, one line per serial read:
 *   # port=COM5 baud=19200 parity=None databits=8 stopbits=1 start=...
 *   1234 0103000a0001a408
 *   1240 !Frame
 */
export function parseCapture(text: string): Capture {
  const meta: Record<string, string> = {};
  const chunks: Chunk[] = [];
  const errors: { t: number; kind: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      for (const m of line.slice(1).matchAll(/(\w+)=(\S+)/g)) meta[m[1]!] = m[2]!;
      continue;
    }
    const space = line.indexOf(' ');
    if (space < 0) continue;
    const t = Number(line.slice(0, space));
    const rest = line.slice(space + 1).trim();
    if (!Number.isFinite(t)) continue;
    if (rest.startsWith('!')) {
      errors.push({ t, kind: rest.slice(1) });
      continue;
    }
    if (!/^([0-9a-fA-F]{2})+$/.test(rest)) continue;
    chunks.push({ t, bytes: Uint8Array.from(Buffer.from(rest, 'hex')) });
  }
  const total = chunks.reduce((n, c) => n + c.bytes.length, 0);
  const bytes = new Uint8Array(total);
  const times = new Float64Array(total);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c.bytes, at);
    times.fill(c.t, at, at + c.bytes.length);
    at += c.bytes.length;
  }
  return { meta, chunks, bytes, times, errors };
}

// ---------------------------------------------------------------------------------------------
// Modbus RTU framing
// ---------------------------------------------------------------------------------------------

/** Modbus RTU CRC-16 (poly 0xA001, init 0xFFFF). On the wire the low byte comes first. */
export function crc16(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0xffff;
  for (let i = start; i < end; i++) {
    crc ^= bytes[i]!;
    for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

/** Appends the CRC to a frame body (used by the tests to build frames). */
export function withCrc(body: number[]): Uint8Array {
  const crc = crc16(Uint8Array.from(body));
  return Uint8Array.from([...body, crc & 0xff, crc >>> 8]);
}

function crcOk(buf: Uint8Array, start: number, len: number): boolean {
  if (len < 4 || start + len > buf.length) return false;
  const crc = crc16(buf, start, start + len - 2);
  return buf[start + len - 2] === (crc & 0xff) && buf[start + len - 1] === crc >>> 8;
}

const KNOWN_FC = new Set([1, 2, 3, 4, 5, 6, 15, 16]);

/**
 * RTU frames carry no length field, so the possible lengths follow from the function code:
 * a request and a response with the same code usually differ in length.
 */
function candidateLengths(buf: Uint8Array, i: number): number[] {
  const fc = buf[i + 1];
  if (fc === undefined) return [];
  if (fc >= 0x80) return KNOWN_FC.has(fc & 0x7f) ? [5] : [];
  switch (fc) {
    case 1:
    case 2:
    case 3:
    case 4: {
      const bc = buf[i + 2];
      return bc === undefined ? [8] : [8, 5 + bc];
    }
    case 5:
    case 6:
      return [8];
    case 15:
    case 16: {
      const bc = buf[i + 6];
      return bc === undefined ? [8] : [8, 9 + bc];
    }
    default:
      return [];
  }
}

export interface RawFrame {
  /** Offset in the capture's byte stream. */
  offset: number;
  bytes: Uint8Array;
}

/**
 * Finds the Modbus RTU frames in a byte stream by checking the CRC at every offset. Timing is
 * not used: the capture timestamps are too coarse to see the 3.5-character gaps.
 * A random sequence passes the check with probability ~1/65536, so on noise the coverage stays
 * near zero, while on a real Modbus bus at the right speed it is close to 100%.
 */
export function scanFrames(buf: Uint8Array): RawFrame[] {
  const frames: RawFrame[] = [];
  let i = 0;
  while (i + 4 <= buf.length) {
    let len = 0;
    if (buf[i]! <= 247) {
      for (const l of candidateLengths(buf, i)) {
        if (crcOk(buf, i, l)) {
          len = l;
          break;
        }
      }
    }
    if (len) {
      frames.push({ offset: i, bytes: buf.subarray(i, i + len) });
      i += len;
    } else {
      i++;
    }
  }
  return frames;
}

/** Share of the bytes that belong to a valid frame (0–1). */
export function coverage(buf: Uint8Array, frames: RawFrame[]): number {
  if (buf.length === 0) return 0;
  return frames.reduce((n, f) => n + f.bytes.length, 0) / buf.length;
}

// ---------------------------------------------------------------------------------------------
// Decoding: pair requests with responses and build the register table
// ---------------------------------------------------------------------------------------------

export type Space = 'coil' | 'discrete' | 'holding' | 'input';

const SPACE_BY_FC: Record<number, Space> = { 1: 'coil', 2: 'discrete', 3: 'holding', 4: 'input', 5: 'coil', 6: 'holding', 15: 'coil', 16: 'holding' };

export type Decoded =
  | { kind: 'read-request'; t: number; addr: number; fc: number; start: number; qty: number }
  | { kind: 'read-response'; t: number; addr: number; fc: number; start: number | null; values: number[] }
  | { kind: 'write'; t: number; addr: number; fc: number; start: number; values: number[] }
  | { kind: 'write-ack'; t: number; addr: number; fc: number; start: number }
  | { kind: 'exception'; t: number; addr: number; fc: number; code: number };

export interface RegisterStats {
  addr: number;
  space: Space;
  reg: number;
  /** Values seen in read responses. */
  reads: number;
  /** Values written by a master (the panel changing a setpoint, for instance). */
  writes: number;
  first: number;
  last: number;
  min: number;
  max: number;
  /** How many times the value differed from the previous one. */
  changes: number;
  firstT: number;
  lastT: number;
}

export interface Analysis {
  frames: Decoded[];
  registers: RegisterStats[];
  /** Read responses that could not be paired with a request (start register unknown). */
  orphanResponses: number;
}

const u16 = (b: Uint8Array, i: number): number => (b[i]! << 8) | b[i + 1]!;

function words(b: Uint8Array, from: number, count: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < count; k++) out.push(u16(b, from + 2 * k));
  return out;
}

function bits(b: Uint8Array, from: number, count: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < count; k++) out.push((b[from + (k >> 3)]! >> (k & 7)) & 1);
  return out;
}

const expectedByteCount = (fc: number, qty: number): number => (fc <= 2 ? Math.ceil(qty / 8) : 2 * qty);

export function decode(frames: RawFrame[], times?: Float64Array): Analysis {
  const out: Decoded[] = [];
  const table = new Map<string, RegisterStats>();
  let orphanResponses = 0;
  let pending = null as { addr: number; fc: number; start: number; qty: number } | null;
  let previous: Uint8Array | null = null;

  const record = (addr: number, fc: number, start: number, values: number[], t: number, how: 'reads' | 'writes'): void => {
    const space = SPACE_BY_FC[fc]!;
    values.forEach((v, k) => {
      const reg = start + k;
      const key = `${addr}/${space}/${reg}`;
      const s = table.get(key);
      if (!s) {
        table.set(key, { addr, space, reg, reads: 0, writes: 0, first: v, last: v, min: v, max: v, changes: 0, firstT: t, lastT: t, [how]: 1 });
        return;
      }
      s[how]++;
      if (v !== s.last) s.changes++;
      s.last = v;
      s.lastT = t;
      s.min = Math.min(s.min, v);
      s.max = Math.max(s.max, v);
    });
  };

  for (const f of frames) {
    const b = f.bytes;
    const t = times?.[f.offset] ?? 0;
    const addr = b[0]!;
    const fc = b[1]!;
    const len = b.length;

    if (fc >= 0x80) {
      out.push({ kind: 'exception', t, addr, fc: fc & 0x7f, code: b[2]! });
      pending = null;
    } else if (fc <= 4) {
      const p = pending;
      const bc = b[2]!;
      if (p && p.addr === addr && p.fc === fc && bc === expectedByteCount(fc, p.qty) && len === 5 + bc) {
        const values = fc <= 2 ? bits(b, 3, p.qty) : words(b, 3, p.qty);
        out.push({ kind: 'read-response', t, addr, fc, start: p.start, values });
        record(addr, fc, p.start, values, t, 'reads');
        pending = null;
      } else if (len === 8) {
        const start = u16(b, 2);
        const qty = u16(b, 4);
        out.push({ kind: 'read-request', t, addr, fc, start, qty });
        pending = { addr, fc, start, qty };
      } else {
        const values = fc <= 2 ? bits(b, 3, bc * 8) : words(b, 3, Math.floor(bc / 2));
        out.push({ kind: 'read-response', t, addr, fc, start: null, values });
        orphanResponses++;
        pending = null;
      }
    } else if (fc === 5 || fc === 6) {
      const start = u16(b, 2);
      const value = fc === 5 ? (u16(b, 4) === 0xff00 ? 1 : 0) : u16(b, 4);
      // The slave answers a single write by echoing the request byte for byte.
      if (previous && previous.length === len && previous.every((x, k) => x === b[k])) {
        out.push({ kind: 'write-ack', t, addr, fc, start });
      } else {
        out.push({ kind: 'write', t, addr, fc, start, values: [value] });
        record(addr, fc, start, [value], t, 'writes');
      }
      pending = null;
    } else {
      // fc 15 / 16: the request carries the data, the response only start and quantity.
      const start = u16(b, 2);
      const qty = u16(b, 4);
      if (len === 9 + b[6]!) {
        const values = fc === 15 ? bits(b, 7, qty) : words(b, 7, qty);
        out.push({ kind: 'write', t, addr, fc, start, values });
        record(addr, fc, start, values, t, 'writes');
      } else {
        out.push({ kind: 'write-ack', t, addr, fc, start });
      }
      pending = null;
    }
    previous = b;
  }

  const registers = [...table.values()].sort((a, b) => a.addr - b.addr || a.space.localeCompare(b.space) || a.reg - b.reg);
  return { frames: out, registers, orphanResponses };
}

// ---------------------------------------------------------------------------------------------
// Fallback for a non-Modbus bus: split the stream into bursts by silence
// ---------------------------------------------------------------------------------------------

export interface Burst {
  t: number;
  /** Silence before the burst (ms); NaN for the first one. */
  gap: number;
  bytes: Uint8Array;
}

/** Groups consecutive chunks into one burst until a silence longer than `gapMs`. */
export function bursts(chunks: Chunk[], gapMs: number): Burst[] {
  const out: { t: number; gap: number; parts: Uint8Array[]; end: number }[] = [];
  for (const c of chunks) {
    const last = out.at(-1);
    if (last && c.t - last.end <= gapMs) {
      last.parts.push(c.bytes);
      last.end = c.t;
    } else {
      out.push({ t: c.t, gap: last ? c.t - last.end : Number.NaN, parts: [c.bytes], end: c.t });
    }
  }
  return out.map((b) => ({ t: b.t, gap: b.gap, bytes: Uint8Array.from(Buffer.concat(b.parts)) }));
}

/** Signed reading of a 16-bit register (outdoor temperatures can be negative). */
export const int16 = (v: number): number => (v & 0x8000 ? v - 0x10000 : v);
