import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bursts, coverage, crc16, decode, int16, parseCapture, scanFrames, withCrc } from '../../tools/rs485/modbus.ts';

const concat = (...parts: Uint8Array[]): Uint8Array => Uint8Array.from(Buffer.concat(parts));

/** Deterministic noise (xorshift), to check that random bytes are not taken for frames. */
function noise(n: number, seed = 12345): Uint8Array {
  let x = seed;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
}

// Read 2 holding registers from 200 on slave 1; the slave answers 205 (20.5 °C) and 48.
const request = withCrc([0x01, 0x03, 0x00, 0xc8, 0x00, 0x02]);
const response = withCrc([0x01, 0x03, 0x04, 0x00, 0xcd, 0x00, 0x30]);

describe('rs485 / crc16', () => {
  it('matches the reference Modbus frame 01 03 00 00 00 0A C5 CD', () => {
    const crc = crc16(Uint8Array.from([0x01, 0x03, 0x00, 0x00, 0x00, 0x0a]));
    assert.equal(crc & 0xff, 0xc5);
    assert.equal(crc >>> 8, 0xcd);
  });
});

describe('rs485 / scanFrames', () => {
  it('finds request and response inside noise, and nothing else', () => {
    const stream = concat(Uint8Array.from([0x00, 0xff, 0x13]), request, response, Uint8Array.from([0x7e]));
    const frames = scanFrames(stream);
    assert.equal(frames.length, 2);
    assert.deepEqual([...frames[0]!.bytes], [...request]);
    assert.equal(frames[1]!.offset, 3 + request.length);
  });

  it('covers a clean Modbus stream almost entirely, random bytes almost not at all', () => {
    const clean = concat(...Array.from({ length: 50 }, () => concat(request, response)));
    assert.equal(coverage(clean, scanFrames(clean)), 1);
    const random = noise(20_000);
    assert.ok(coverage(random, scanFrames(random)) < 0.01);
  });
});

describe('rs485 / decode', () => {
  it('pairs a read with its response and fills the register table', () => {
    const later = withCrc([0x01, 0x03, 0x04, 0x00, 0xd2, 0x00, 0x30]); // 210 = 21.0 °C
    const stream = concat(request, response, request, later);
    const a = decode(scanFrames(stream));
    assert.deepEqual(
      a.frames.map((f) => f.kind),
      ['read-request', 'read-response', 'read-request', 'read-response'],
    );
    const r200 = a.registers.find((r) => r.reg === 200)!;
    assert.deepEqual({ reads: r200.reads, first: r200.first, last: r200.last, min: r200.min, max: r200.max, changes: r200.changes }, {
      reads: 2,
      first: 205,
      last: 210,
      min: 205,
      max: 210,
      changes: 1,
    });
    assert.equal(a.registers.find((r) => r.reg === 201)!.changes, 0);
    assert.equal(a.orphanResponses, 0);
  });

  it('records writes (single and multiple) and ignores the echo of a single write', () => {
    const single = withCrc([0x02, 0x06, 0x04, 0xba, 0x00, 0xd2]); // register 1210 <- 210
    const multi = withCrc([0x02, 0x10, 0x00, 0x0a, 0x00, 0x02, 0x04, 0x00, 0x01, 0xff, 0xf6]);
    const multiAck = withCrc([0x02, 0x10, 0x00, 0x0a, 0x00, 0x02]);
    const a = decode(scanFrames(concat(single, single, multi, multiAck)));
    assert.deepEqual(
      a.frames.map((f) => f.kind),
      ['write', 'write-ack', 'write', 'write-ack'],
    );
    const r1210 = a.registers.find((r) => r.reg === 1210)!;
    assert.equal(r1210.writes, 1);
    assert.equal(r1210.last, 210);
    assert.equal(int16(a.registers.find((r) => r.reg === 11)!.last), -10);
  });

  it('decodes exceptions and coil reads', () => {
    const exception = withCrc([0x03, 0x83, 0x02]);
    const coilReq = withCrc([0x04, 0x01, 0x00, 0x00, 0x00, 0x0a]);
    const coilResp = withCrc([0x04, 0x01, 0x02, 0b0000_0101, 0b0000_0010]);
    const a = decode(scanFrames(concat(exception, coilReq, coilResp)));
    assert.deepEqual(a.frames[0], { kind: 'exception', t: 0, addr: 3, fc: 3, code: 2 });
    const coils = a.registers.filter((r) => r.space === 'coil').map((r) => r.last);
    assert.deepEqual(coils, [1, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
  });

  it('counts a response without its request as orphan', () => {
    const a = decode(scanFrames(response));
    assert.equal(a.orphanResponses, 1);
    assert.equal(a.registers.length, 0);
  });
});

describe('rs485 / capture files and bursts', () => {
  const text = [
    '# port=COM5 baud=19200 parity=None databits=8 stopbits=1 start=2026-11-14T10:00:00',
    `10 ${Buffer.from(request).toString('hex')}`,
    '12 !Frame',
    `15 ${Buffer.from(response).toString('hex').slice(0, 8)}`,
    `16 ${Buffer.from(response).toString('hex').slice(8)}`,
    '200 aabb',
    'garbage line',
  ].join('\r\n');

  it('parses header, chunks with times, and serial errors', () => {
    const c = parseCapture(text);
    assert.equal(c.meta['baud'], '19200');
    assert.equal(c.meta['parity'], 'None');
    assert.equal(c.chunks.length, 4);
    assert.equal(c.bytes.length, request.length + response.length + 2);
    assert.equal(c.times[0], 10);
    assert.equal(c.times[request.length], 15);
    assert.deepEqual(c.errors, [{ t: 12, kind: 'Frame' }]);
    const a = decode(scanFrames(c.bytes), c.times);
    assert.equal(a.frames[1]!.t, 15);
  });

  it('splits the stream into bursts on silences longer than the gap', () => {
    const b = bursts(parseCapture(text).chunks, 20);
    assert.equal(b.length, 2);
    assert.equal(b[0]!.bytes.length, request.length + response.length);
    assert.ok(Number.isNaN(b[0]!.gap));
    assert.equal(b[1]!.gap, 184);
  });
});
