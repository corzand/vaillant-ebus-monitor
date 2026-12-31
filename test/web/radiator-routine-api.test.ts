import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { RadiatorController } from '../../src/control/radiator.ts';
import { silentLogger } from '../../src/log.ts';
import { DEFAULT_SETTINGS, LIMITS, MAX_WINDOWS } from '../../src/radiator/settings.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';
import { Store } from '../../src/store/store.ts';
import { createWebServer } from '../../src/web/server.ts';

const NOW = Math.floor(Date.now() / 1000);
const JSON_TYPE = { 'content-type': 'application/json' };
const ROUTINE = '/api/radiator/routine';

async function serve(db: Db, radiatorControl?: RadiatorController): Promise<{ server: Server; base: string }> {
  const tk = new TimeKeeper(() => true);
  const server = createWebServer({
    db,
    store: new Store(db, {}, tk, { maxPendingSec: 3600 }),
    acquisition: { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition,
    catalog: {},
    timeKeeper: tk,
    staticDir: tmpdir(),
    log: silentLogger,
    ...(radiatorControl ? { radiatorControl } : {}),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe('radiator routine API', () => {
  let dir: string;
  let db: Db;
  let server: Server;
  let base: string;
  const commands: string[] = [];

  const get = async () => (await (await fetch(base + ROUTINE)).json()) as any;
  const post = async (path: string, body: unknown, headers: Record<string, string> = JSON_TYPE) => {
    const r = await fetch(base + ROUTINE + path, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-radiator-api-'));
    db = openDb(join(dir, 'r.db'));
    const control = new RadiatorController({
      db,
      on: async () => (commands.push('on'), 900),
      off: async () => void commands.push('off'),
      isOn: async () => false,
      reader: { status: () => ({ lastReadingTs: null, lastReading: null, failuresInARow: 0, lastError: null }), exclusive: (fn) => fn() },
      room: () => ({ lastTs: NOW, lastTemp: 19, changedTs: NOW, battery: 80, failuresInARow: 0, lastError: null }),
      lastMotion: () => null,
      notifier: { send: async () => {} },
      log: silentLogger,
    });
    ({ server, base } = await serve(db, control));
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('gives the settings, off at first, their limits and the state', async () => {
    const body = await get();
    assert.equal(body.available, true);
    assert.equal(body.settings.enabled, false);
    assert.deepEqual([body.settings, body.defaults, body.limits, body.maxWindows], [DEFAULT_SETTINGS, DEFAULT_SETTINGS, LIMITS, MAX_WINDOWS]);
    assert.deepEqual([body.status.enabled, body.status.running, body.status.boostUntil], [false, null, null]);
  });

  it('refuses "heat now" while the routine is off', async () => {
    assert.equal((await post('/boost', { minutes: 30 })).status, 409);
  });

  it('saves valid settings, and only those, recording the change', async () => {
    const bad = await post('/settings', { target: 30, workdays: [{ fromMin: 600, toMin: 500, ahead: true }] });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /Temperatura \(°C\): tra 16 e 24/);
    assert.match(bad.body.error, /Giorni lavorativi: ogni fascia/);
    assert.deepEqual((await get()).settings, DEFAULT_SETTINGS);

    const workdays = [{ fromMin: 420, toMin: 480, ahead: true }];
    const ok = await post('/settings', { target: 20.5, workdays });
    assert.equal(ok.status, 200);
    assert.deepEqual((await get()).settings, { ...DEFAULT_SETTINGS, target: 20.5, workdays });
    const events = listEvents(db, 0, NOW + 3600, ['radiator_settings']);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0]!.data, { from: { target: 21, workdays: DEFAULT_SETTINGS.workdays }, to: { target: 20.5, workdays } });
    assert.deepEqual(commands, [], 'the routine is off: nothing switched');
  });

  it('refuses a change that is not a JSON request of the dashboard itself', async () => {
    for (const path of ['/settings', '/boost']) {
      assert.equal((await post(path, { enabled: true, minutes: 30 }, { 'content-type': 'text/plain' })).status, 415);
      assert.equal((await post(path, { enabled: true, minutes: 30 }, { ...JSON_TYPE, 'sec-fetch-site': 'cross-site' })).status, 403);
    }
    assert.equal((await get()).settings.enabled, false);
  });

  it('starts and stops "heat now", for at most two hours', async () => {
    assert.equal((await post('/settings', { enabled: true, workdays: [], holidays: [] })).status, 200);
    for (const minutes of [-1, 121, 1.5, '30', null]) assert.equal((await post('/boost', { minutes })).status, 400, String(minutes));
    assert.equal((await post('/boost', { minutes: 30 })).status, 200);
    const { boostUntil } = (await get()).status;
    assert.ok(Math.abs(boostUntil - (Date.now() / 1000 + 1800)) < 10);
    assert.equal((await post('/boost', { minutes: 0 })).status, 200);
    assert.equal((await get()).status.boostUntil, null);
  });
});

describe('radiator routine API without RADIATOR_CONTROL', () => {
  it('says it is not available and refuses every change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pdc-radiator-api-'));
    const db = openDb(join(dir, 'r.db'));
    const { server, base } = await serve(db);
    try {
      const body = (await (await fetch(base + ROUTINE)).json()) as any;
      assert.deepEqual([body.available, body.status, body.settings.enabled], [false, null, false]);
      for (const path of ['/settings', '/boost']) {
        const r = await fetch(base + ROUTINE + path, { method: 'POST', headers: JSON_TYPE, body: '{"enabled":true,"minutes":30}' });
        assert.equal(r.status, 404);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
