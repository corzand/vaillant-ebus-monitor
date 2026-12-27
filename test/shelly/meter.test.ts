import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger } from '../../src/log.ts';
import { parseShellyStatus, readShelly, type ShellyConfig } from '../../src/shelly/meter.ts';
import { openDb } from '../../src/store/db.ts';
import { PlugReader, plugRows, RADIATOR_DEVICE } from '../../src/tuya/reader.ts';
import { FakeShelly } from '../support/fake-shelly.ts';

describe('Shelly with a power meter', () => {
  const shelly = new FakeShelly();
  let config: ShellyConfig;

  before(async () => {
    config = { host: '127.0.0.1', port: await shelly.start(), timeoutMs: 300 };
  });
  after(() => shelly.stop());
  beforeEach(() => {
    shelly.mode = 'answer';
    shelly.hasMeter = true;
    shelly.on = true;
    shelly.powerW = 1.76;
    shelly.requests.length = 0;
  });

  it('reads power and relay, asking only GET /status', async () => {
    assert.deepEqual(await readShelly(config), { powerW: 1.76, voltageV: null, currentA: null, on: true });
    shelly.on = false;
    shelly.powerW = 0;
    assert.deepEqual(await readShelly(config), { powerW: 0, voltageV: null, currentA: null, on: false });
    assert.deepEqual(shelly.requests, ['GET /status', 'GET /status'], 'a GET on /relay or /settings could write');
  });

  it('refuses a device without a meter: its 0 W is not a measure', async () => {
    shelly.hasMeter = false;
    await assert.rejects(readShelly(config), /no power meter/);
  });

  it('refuses a meter that is not valid and answers that are not a status', () => {
    assert.equal(parseShellyStatus({ relays: [{ ison: true }], meters: [{ power: 5, is_valid: false, total: 1 }] }), null);
    assert.equal(parseShellyStatus({ meters: [{ power: 5, is_valid: true, total: 1 }] }), null);
    assert.equal(parseShellyStatus({}), null);
    assert.equal(parseShellyStatus(null), null);
  });

  it('fails cleanly on silence, an HTTP error or no device', async () => {
    shelly.mode = 'silent';
    await assert.rejects(readShelly(config), /no answer in 300 ms/);
    shelly.mode = 'error';
    await assert.rejects(readShelly(config), /HTTP 500/);
    await assert.rejects(readShelly({ ...config, port: 1 }), /shelly 127\.0\.0\.1: /);
  });

  it('is stored each minute by the plugs\' reader, without voltage and current', async () => {
    const db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-shelly-')), 's.db'));
    const reader = new PlugReader(db, RADIATOR_DEVICE, config, silentLogger);
    shelly.powerW = 500.5;
    await reader.tick(1_798_380_000);
    assert.equal(plugRows(db, RADIATOR_DEVICE, 0, 2e9)[0]!.powerW, 500.5);
    assert.deepEqual({ ...db.prepare('SELECT voltage_v, current_a FROM plug').get() }, { voltage_v: null, current_a: null });
    assert.equal(reader.status().lastReading?.on, true);
    db.close();
  });
});
