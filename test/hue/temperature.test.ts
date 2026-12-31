import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../src/config.ts';
import { bathTemps, HueTemperature, parseTemperature, runBathRetention, storeBathTemp } from '../../src/hue/temperature.ts';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { FakeHue } from '../support/fake-hue.ts';

const T0 = 1_798_617_600;

describe('bathroom temperature from the Hue sensor', () => {
  let db: Db;
  let hue: FakeHue;
  let reader: HueTemperature;
  let httpPort: number;

  beforeEach(async () => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-bath-')), 'b.db'));
    hue = new FakeHue();
    httpPort = await hue.start();
    reader = new HueTemperature(db, { host: '127.0.0.1', httpPort, key: hue.key }, silentLogger);
  });
  afterEach(() => hue.stop());

  it('reads and stores the value, only with GETs of what it needs', async () => {
    await reader.tick(T0);
    assert.deepEqual(reader.status(), { lastTs: T0, lastTemp: 19.2, changedTs: Date.parse('2026-12-30T07:57:31Z') / 1000, battery: 6, failuresInARow: 0, lastError: null });
    assert.deepEqual(bathTemps(db, T0, T0 + 1), [{ ts: T0, temp: 19.2 }]);
    await reader.tick(T0 + 60);
    const resource = 'GET /clip/v2/resource/';
    const reading = [`${resource}temperature/a-temperature`, `${resource}zigbee_connectivity/a-zigbee_connectivity`, `${resource}device_power/a-device_power`];
    assert.deepEqual(hue.requests.toSorted(), [`${resource}device`, ...reading, ...reading].toSorted(), 'the device list only once');
  });

  it('does not take the last value of a sensor that is no longer connected', async () => {
    await reader.tick(T0);
    hue.connectivity = 'connectivity_issue';
    await reader.tick(T0 + 60);
    const s = reader.status();
    assert.equal(s.lastTs, T0);
    assert.equal(s.failuresInARow, 1);
    assert.match(s.lastError!, /connectivity_issue/);
    assert.equal(bathTemps(db, T0, T0 + 3600).length, 1);
    hue.connectivity = 'connected';
    await reader.tick(T0 + 120);
    assert.deepEqual([reader.status().lastTs, reader.status().failuresInARow], [T0 + 120, 0]);
  });

  it('finds the sensor again after it is replaced', async () => {
    await reader.tick(T0);
    hue.ids = 'b';
    hue.temp = 21;
    await reader.tick(T0 + 60);
    assert.equal(reader.status().failuresInARow, 1);
    await reader.tick(T0 + 120);
    assert.equal(reader.status().lastTemp, 21);
  });

  it('says why when the sensor is not there or the bridge refuses', async () => {
    const tick = async (config: { key?: string; sensor?: string }) => {
      const r = new HueTemperature(db, { host: '127.0.0.1', httpPort, key: hue.key, ...config }, silentLogger);
      await r.tick(T0);
      return r.status().lastError!;
    };
    assert.match(await tick({ sensor: 'Cucina' }), /no device named "Cucina"/);
    assert.match(await tick({ sensor: 'Lampada' }), /no temperature sensor/);
    assert.match(await tick({ key: 'wrong' }), /HTTP 403/);
  });

  it('refuses values the bridge does not vouch for', () => {
    const value = (temperature: unknown, enabled = true) => ({ enabled, temperature: temperature as object });
    assert.deepEqual(parseTemperature(value({ temperature: 20.1, temperature_valid: true })), { temp: 20.1, changed: null }, 'older bridges: no report');
    assert.throws(() => parseTemperature(value({ temperature: 20.1, temperature_valid: false })), /not valid/);
    assert.throws(() => parseTemperature(value({ temperature: 20.1 }, false)), /turned off/);
    assert.throws(() => parseTemperature(value({ temperature: '20' })), /no temperature/);
    assert.throws(() => parseTemperature(undefined), /no temperature/);
  });

  it('keeps the changes, and a repeated value once a quarter of an hour', () => {
    for (const [after, temp] of [[0, 19.2], [60, 19.2], [120, 19.3], [1020, 19.3]] as const) storeBathTemp(db, T0 + after, temp);
    assert.deepEqual(bathTemps(db, T0, T0 + 3600).map((r) => r.ts - T0), [0, 120, 1020]);
    assert.equal(runBathRetention(db, T0 + 400 * 86_400, 395), 3);
  });
});

describe('Hue settings', () => {
  it('are read with or without the recirculation; plain HTTP only when written out', () => {
    assert.equal(loadConfig({}).hue, undefined);
    assert.deepEqual(loadConfig({ HUE_BRIDGE: '10.0.0.2', HUE_KEY: 'k', HUE_MOTION_SENSOR: 'Bagno' }).hue, { host: '10.0.0.2', key: 'k', sensor: 'Bagno' });
    assert.deepEqual(loadConfig({ HUE_BRIDGE: 'http://127.0.0.1:8095', HUE_KEY: 'k' }).hue, { host: '127.0.0.1', key: 'k', httpPort: 8095 });
    assert.throws(() => loadConfig({ HUE_KEY: 'k' }), /go together/);
  });
});
