import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import { PlugReader, RADIATOR_DEVICE, storePlugReading } from '../../src/tuya/reader.ts';
import { RADIATOR_ON_W as SERVER_ON_W } from '../../src/tuya/summary.ts';
import { createWebServer } from '../../src/web/server.ts';
import { bathTemps, HueTemperature, storeBathTemp } from '../../src/hue/temperature.ts';
import { RADIATOR_ON_W, radiatorState, roomState } from '../../web/src/radiator-view.ts';

const NOW = Math.floor(Date.now() / 1000);
const START = Math.floor((NOW - 4 * 86_400) / 3600) * 3600;

describe('web server, electric radiator', () => {
  let dir: string;
  let db: Db;
  const servers: Server[] = [];
  const listen = async (radiator?: PlugReader, bathTemp?: HueTemperature) => {
    const tk = new TimeKeeper(() => true);
    const acquisition = { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition;
    const server = createWebServer({ db, store: new Store(db, {}, tk, { maxPendingSec: 3600 }), acquisition, catalog: {}, timeKeeper: tk, staticDir: join(dir, 'dist'), log: silentLogger, ...(radiator ? { plugs: { radiator } } : {}), ...(bathTemp ? { bathTemp } : {}) });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const get = async (base: string, path: string) => {
    const r = await fetch(base + path);
    return { status: r.status, body: (await r.json()) as any };
  };

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-web-radiator-'));
    mkdirSync(join(dir, 'dist'));
    db = openDb(join(dir, 'web.db'));
    // Three days from START: 20 minutes at 500 W every hour, 2 W in between.
    for (let ts = START; ts < START + 3 * 86_400; ts += 60) storePlugReading(db, RADIATOR_DEVICE, ts, { powerW: (ts - START) % 3600 < 1200 ? 500 : 2, voltageV: null, currentA: null });
  });
  after(async () => {
    for (const s of servers) await new Promise<void>((resolve) => s.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const reader = () => new PlugReader(db, RADIATOR_DEVICE, { host: 'h', port: 1, timeoutMs: 10 }, silentLogger);

  it('answers 404 when it is not configured', async () => {
    assert.equal((await get(await listen(), '/api/radiator')).status, 404);
  });

  it('gives energy, heating time and minute power of one day', async () => {
    const { status, body } = await get(await listen(reader()), `/api/radiator?from=${START}&to=${START + 86_400}`);
    assert.equal(status, 200);
    assert.ok(Math.abs(body.summary.kwh - 24 * (500 / 3 + 2 * (2 / 3)) / 1000) < 1e-6, String(body.summary.kwh));
    assert.equal(body.summary.heatingSec, 24 * 1200);
    assert.equal(body.summary.maxW, 500);
    assert.equal(body.summary.coverage, 1);
    assert.equal(body.series.resolution, 'raw');
    assert.equal(body.series.ts.length, 1440);
    assert.equal(body.days, null);
  });

  it('gives quarters and days beyond two days, the days adding up to the total', async () => {
    const { body } = await get(await listen(reader()), `/api/radiator?from=${START}&to=${START + 3 * 86_400}`);
    assert.equal(body.series.resolution, 'quarter');
    assert.ok(body.days.length >= 3);
    const sum = body.days.reduce((a: number, d: { kwh: number }) => a + d.kwh, 0);
    assert.ok(Math.abs(sum - body.summary.kwh) < 1e-6);
  });

  it('gives the bathroom temperature up to two days, only when it is read', async () => {
    for (const [after, temp] of [[600, 19.2], [900, 19.4], [86_400, 21]] as const) storeBathTemp(db, START + after, temp);
    const day = `/api/radiator?from=${START}&to=${START + 86_400}`;
    assert.equal((await get(await listen(reader()), day)).body.room, null);
    const base = await listen(reader(), new HueTemperature(db, { host: 'h', key: 'k' }, silentLogger));
    const { room } = (await get(base, day)).body;
    assert.deepEqual(room.readings, bathTemps(db, START, START + 86_400));
    assert.equal(room.readings.length, 2);
    assert.equal(room.status.lastTemp, null);
    assert.equal((await get(base, `/api/radiator?from=${START}&to=${START + 3 * 86_400}`)).body.room.readings, null);
  });
});

describe('dashboard: electric radiator', () => {
  it('says what it is doing', () => {
    assert.deepEqual(radiatorState(499.7, true), { value: '500 W', sub: 'scalda', heating: true });
    assert.deepEqual(radiatorState(1.76, true), { value: 'Fermo', sub: 'in attesa, 2 W', heating: false });
    assert.deepEqual(radiatorState(0, false), { value: 'Spento', sub: 'spento dallo Shelly', heating: false });
    assert.deepEqual(radiatorState(0, true), { value: 'Spento', sub: 'non assorbe corrente', heating: false }, 'its own switch');
    assert.equal(radiatorState(0, null).value, 'Spento', 'relay not known yet');
    assert.deepEqual(radiatorState(null, true), { value: '—', sub: 'nessuna lettura', heating: false });
  });

  it('gives the bathroom temperature, and says when its sensor needs a hand', () => {
    const status = { lastTs: NOW, lastTemp: 19.2, changedTs: NOW, battery: 80, failuresInARow: 0, lastError: null };
    assert.deepEqual(roomState(status), { value: '19,2 °C', ok: true, note: null });
    assert.match(roomState({ ...status, battery: 6 }).note!, /pila .* al 6%/);
    const lost = roomState({ ...status, failuresInARow: 3, lastError: 'Hue: sensor connectivity_issue' });
    assert.equal(lost.value, '—', 'an old value is not shown as the temperature now');
    assert.match(lost.note!, /da 3 minuti \(Hue: sensor connectivity_issue\)/);
    assert.equal(roomState({ ...status, lastTs: null, lastTemp: null }).value, '—', 'before the first reading');
  });

  it('uses the server\'s threshold', () => {
    assert.equal(RADIATOR_ON_W, SERVER_ON_W);
  });
});
