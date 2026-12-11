import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readPlug, parseStatus, type PlugConfig } from '../../src/tuya/plug.ts';
import { crc32, decodeFrames, decrypt, encodeFrame, encrypt, openPayload, READ_ONLY_DPS, readRequest } from '../../src/tuya/protocol.ts';
import { FakeTuyaPlug } from '../support/fake-tuya.ts';

const KEY = Buffer.from('0123456789abcdef');

describe('Tuya protocol', () => {
  it('computes the standard CRC-32', () => {
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  });

  it('encrypts and decrypts with AES-128-ECB and PKCS#7 padding', () => {
    const plain = Buffer.from('{"dps":{"19":4858}}');
    const data = encrypt(KEY, plain);
    assert.equal(data.length % 16, 0);
    assert.deepEqual(decrypt(KEY, data), plain);
  });

  it('asks only for current, power and voltage, with null values', () => {
    const frame = readRequest(KEY, 'dev', 7, 1_796_988_733);
    assert.equal(frame.readUInt32BE(8), 0x0d);
    const payload = frame.subarray(16, frame.length - 8);
    assert.equal(payload.subarray(0, 3).toString(), '3.3');
    const body = JSON.parse(decrypt(KEY, payload.subarray(15)).toString());
    assert.deepEqual(body, { devId: 'dev', uid: 'dev', t: '1796988733', dps: { '18': null, '19': null, '20': null } });
  });

  it('refuses any data point that can be written: switch, countdown, energy counter', () => {
    assert.deepEqual([...READ_ONLY_DPS], ['18', '19', '20']);
    for (const dps of [['1'], ['9'], ['17'], ['18', '1'], ['19', '9'], [], ['21']]) {
      assert.throws(() => readRequest(KEY, 'dev', 1, 0, dps), /only the read-only data points/, `dps ${dps.join(',')}`);
    }
  });

  it('decodes answer frames, keeps an incomplete one and rejects a bad checksum', () => {
    const answer = encodeFrame(3, 0x08, Buffer.concat([Buffer.alloc(4), encrypt(KEY, Buffer.from('{"dps":{"19":21}}'))]));
    const { frames, rest } = decodeFrames(Buffer.concat([answer, answer.subarray(0, 10)]));
    assert.equal(frames.length, 1);
    assert.equal(frames[0]!.cmd, 0x08);
    assert.equal(frames[0]!.retcode, 0);
    assert.deepEqual(openPayload(KEY, frames[0]!.payload), { dps: { '19': 21 } });
    assert.equal(rest.length, 10);
    const broken = Buffer.from(answer);
    broken[20] = broken[20]! ^ 0xff;
    assert.throws(() => decodeFrames(broken), /checksum/);
  });

  it('turns the raw values into W, V and A', () => {
    assert.deepEqual(parseStatus({ dps: { '18': 2281, '19': 4858, '20': 2339 } }), { powerW: 485.8, voltageV: 233.9, currentA: 2.281 });
    assert.equal(parseStatus({ dps: { '19': 21 } }), null);
    assert.equal(parseStatus(null), null);
  });
});

describe('readPlug against a fake plug', () => {
  const plug = new FakeTuyaPlug();
  let config: PlugConfig;

  before(async () => {
    const port = await plug.start();
    config = { host: '127.0.0.1', port, deviceId: plug.deviceId, localKey: plug.key.toString(), timeoutMs: 1000 };
  });
  after(() => plug.stop());
  beforeEach(() => {
    plug.mode = 'answer';
    plug.requests.length = 0;
  });

  it('reads power, voltage and current, sending only the read-only data points', async () => {
    assert.deepEqual(await readPlug(config), { powerW: 485.8, voltageV: 233.9, currentA: 2.281 });
    assert.deepEqual(plug.requests, [{ cmd: 0x0d, dps: ['18', '19', '20'], values: [null, null, null] }]);
  });

  it('gives up after the timeout when the plug does not answer', async () => {
    plug.mode = 'silent';
    await assert.rejects(readPlug(config), /no answer in 1000 ms/);
  });

  it('fails cleanly when the plug hangs up or is not there', async () => {
    plug.mode = 'close';
    await assert.rejects(readPlug(config), /closed|reset|ECONNRESET/);
    await assert.rejects(readPlug({ ...config, port: 1 }), /ECONNREFUSED|EACCES/);
  });

  it('refuses a key of the wrong length before connecting', async () => {
    await assert.rejects(readPlug({ ...config, localKey: 'short' }), /16 characters/);
    assert.equal(plug.requests.length, 0);
  });
});
