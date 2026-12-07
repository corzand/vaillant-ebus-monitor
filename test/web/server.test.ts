import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition, Health } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import type { Catalog } from '../../src/catalog/types.ts';
import { runHourlyAggregation } from '../../src/jobs/hourly.ts';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { insertEvent } from '../../src/store/queries.ts';
import { Store } from '../../src/store/store.ts';
import { createWebServer } from '../../src/web/server.ts';

const CATALOG: Catalog = {
  flowTemp: { group: 'process', label: 'Mandata', unit: '°C', source: { circuit: 'hmu', message: 'Flow' }, verified: true },
  outdoorTemp: { group: 'process', label: 'Esterna', unit: '°C', source: { circuit: '700', message: 'Out' }, verified: false },
  heatCurve: { group: 'parameter', label: 'Curva', unit: '', source: { circuit: '700', message: 'Curve' }, verified: true },
};

const NOW = Math.floor(Date.now() / 1000);
const HOUR = Math.floor(NOW / 3600) * 3600;

describe('web server', () => {
  let dir: string;
  let db: Db;
  let server: Server;
  let base: string;
  let synced = true;
  let health: Health = { ok: true, clockSynced: true, busDown: false, lastSuccessAgeSec: 5, lastFlushError: null };
  const tk = new TimeKeeper(() => synced);

  const get = async (path: string) => {
    const r = await fetch(base + path);
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  const post = async (path: string, body: string) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    return { status: r.status, body: (await r.json()) as any };
  };

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-web-'));
    db = openDb(join(dir, 'web.db'));
    const store = new Store(db, CATALOG, tk, { maxPendingSec: 3600 });
    // Three days of one row per 10 minutes, ending 10 minutes ago.
    const insert = db.prepare('INSERT INTO process (ts, flowTemp, outdoorTemp) VALUES (?, ?, ?)');
    for (let ts = NOW - 3 * 86_400; ts < NOW - 600; ts += 600) insert.run(ts, 25, 8);
    runHourlyAggregation(db, ['flowTemp', 'outdoorTemp'], NOW);
    // One reading still in the in-memory buffer.
    store.addRound({ group: 'process', stamp: tk.stamp(), values: { flowTemp: 26, outdoorTemp: 9 }, requests: 1, failedRequests: 0, transportFailures: 0, retried: 0, recovered: 0, signal: true, problems: [] });
    insertEvent(db, 'setting_change', NOW - 3600, { key: 'heatCurve', from: 0.4, to: 0.2 });
    insertEvent(db, 'cycle', NOW - 1800, { complete: true });

    const staticDir = join(dir, 'dist');
    mkdirSync(staticDir);
    writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>test</title>');
    writeFileSync(join(dir, 'secret.txt'), 'outside the static folder');

    const acquisition = { health: () => health, latest: () => undefined } as unknown as Acquisition;
    server = createWebServer({ db, store, acquisition, catalog: CATALOG, timeKeeper: tk, staticDir, log: silentLogger });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers /health with 200 when healthy and 503 otherwise', async () => {
    assert.equal((await get('/health')).status, 200);
    health = { ...health, ok: false, busDown: true };
    const r = await get('/health');
    assert.equal(r.status, 503);
    assert.equal(r.body.busDown, true);
    health = { ...health, ok: true, busDown: false };
  });

  it('keeps /health/live at 200 while the bus is down, and 503 only when the database cannot be written', async () => {
    health = { ...health, ok: false, busDown: true };
    assert.equal((await get('/health/live')).status, 200);
    health = { ...health, lastFlushError: 'disk I/O error' };
    assert.equal((await get('/health/live')).status, 503);
    health = { ok: true, clockSynced: true, busDown: false, lastSuccessAgeSec: 5, lastFlushError: null };
  });

  it('exposes the catalog labels for the dashboard', async () => {
    const r = await get('/api/catalog');
    assert.deepEqual(r.body.outdoorTemp, { group: 'process', label: 'Esterna', unit: '°C', verified: false });
  });

  describe('/api/series', () => {
    it('returns raw readings up to 2 days, including the ones not yet written to disk', async () => {
      const r = await get(`/api/series?cols=flowTemp&from=${NOW - 3600}&to=${NOW + 60}`);
      assert.equal(r.status, 200);
      assert.equal(r.body.resolution, 'raw');
      assert.equal(r.body.values.flowTemp.at(-1), 26); // buffered reading
      assert.equal(r.body.ts.length, r.body.values.flowTemp.length);
    });

    it('switches to hourly averages beyond 2 days', async () => {
      const r = await get(`/api/series?cols=flowTemp,outdoorTemp&from=${HOUR - 3 * 86_400}&to=${HOUR}`);
      assert.equal(r.body.resolution, 'hour');
      assert.ok(r.body.ts.length >= 70);
      assert.ok(r.body.ts.every((t: number) => t % 3600 === 0));
      assert.equal(r.body.values.outdoorTemp[0], 8);
    });

    it('rejects missing or unknown metrics, and inverted ranges', async () => {
      assert.equal((await get('/api/series')).status, 400);
      assert.equal((await get('/api/series?cols=flowTemp,heatCurve')).status, 400); // parameters are not series
      assert.equal((await get('/api/series?cols=flowTemp";DROP TABLE process;--')).status, 400);
      assert.equal((await get(`/api/series?cols=flowTemp&from=${NOW}&to=${NOW - 10}`)).status, 400);
      assert.equal((await get('/api/series?cols=flowTemp&from=abc')).status, 400);
    });
  });

  it('lists events filtered by kind, newest first', async () => {
    const all = await get(`/api/events?from=${NOW - 86_400}`);
    assert.deepEqual(all.body.map((e: { kind: string }) => e.kind), ['cycle', 'setting_change']);
    const changes = await get(`/api/events?from=${NOW - 86_400}&kinds=setting_change`);
    assert.deepEqual(changes.body[0].data, { key: 'heatCurve', from: 0.4, to: 0.2 });
  });

  it('answers /api/today, and 503 while the clock is not synchronised', async () => {
    const r = await get('/api/today');
    assert.equal(r.status, 200);
    assert.ok(r.body.since <= NOW && NOW - r.body.since < 25 * 3600);
    // No power metric in this catalog and no daily report: nothing to estimate.
    assert.equal(r.body.compressorKwh, null);
    assert.equal(r.body.electricKwh, null);
    synced = false;
    assert.equal((await get('/api/today')).status, 503);
    synced = true;
  });

  it('answers /api/summary for the period, and refuses inverted spans and an unsynchronised clock', async () => {
    const r = await get(`/api/summary?from=${NOW - 86_400}&to=${NOW + 60}`);
    assert.equal(r.status, 200);
    assert.ok(Math.abs(r.body.hours - 24) < 0.1);
    // Only temperatures in this catalog: the sensor's outdoor mean, no energy.
    assert.equal(r.body.meanOutdoorSource, 'sensor');
    assert.ok(r.body.meanOutdoor >= 8 && r.body.meanOutdoor <= 9);
    assert.equal(r.body.compressorKwh, null);
    assert.equal(r.body.counter.days, 0);
    assert.equal((await get(`/api/summary?from=${NOW}&to=${NOW - 60}`)).status, 400);
    synced = false;
    assert.equal((await get('/api/summary')).status, 503);
    synced = true;
  });

  describe('POST /api/notes', () => {
    it('stores a note as an event', async () => {
      const r = await post('/api/notes', JSON.stringify({ text: '  finestre aperte  ' }));
      assert.equal(r.status, 200);
      const notes = await get(`/api/events?from=${NOW - 60}&kinds=note`);
      assert.equal(notes.body[0].data.text, 'finestre aperte');
    });

    it('accepts an explicit time within the last 30 days only', async () => {
      assert.equal((await post('/api/notes', JSON.stringify({ text: 'ieri', ts: NOW - 86_400 }))).status, 200);
      assert.equal((await post('/api/notes', JSON.stringify({ text: 'futuro', ts: NOW + 3600 }))).status, 400);
      assert.equal((await post('/api/notes', JSON.stringify({ text: 'vecchia', ts: NOW - 40 * 86_400 }))).status, 400);
    });

    it('rejects empty, too long, oversized or malformed notes', async () => {
      assert.equal((await post('/api/notes', JSON.stringify({ text: ' ' }))).status, 400);
      assert.equal((await post('/api/notes', JSON.stringify({ text: 'x'.repeat(1001) }))).status, 400);
      assert.equal((await post('/api/notes', JSON.stringify({ text: 'x'.repeat(5000) }))).status, 413);
      assert.equal((await post('/api/notes', '{not json')).status, 400);
    });

    it('refuses notes while the clock is not synchronised', async () => {
      synced = false;
      assert.equal((await post('/api/notes', JSON.stringify({ text: 'ora sbagliata' }))).status, 503);
      synced = true;
    });
  });

  it('serves the dashboard and nothing outside its folder', async () => {
    const index = await fetch(base + '/');
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type') ?? '', /text\/html/);
    assert.equal((await fetch(base + '/../secret.txt')).status, 404);
    assert.equal((await fetch(base + '/%2e%2e/secret.txt')).status, 404);
    assert.equal((await fetch(base + '/missing.js')).status, 404);
  });

  it('only accepts POST on /api/notes', async () => {
    assert.equal((await fetch(base + '/api/series', { method: 'DELETE' })).status, 405);
    assert.equal((await fetch(base + '/health', { method: 'POST' })).status, 405);
  });
});

describe('web server through the Cloudflare tunnel', () => {
  let dir: string;
  let db: Db;
  const servers: Server[] = [];
  const start = async (remoteAuth?: { user: string; password: string }) => {
    const store = new Store(db, CATALOG, new TimeKeeper(() => true), { maxPendingSec: 3600 });
    const acquisition = { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition;
    const server = createWebServer({ db, store, acquisition, catalog: CATALOG, timeKeeper: new TimeKeeper(() => true), staticDir: dir, log: silentLogger, ...(remoteAuth ? { remoteAuth } : {}) });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  const AUTH = { user: 'pdc', password: 'a-long-random-password' };

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-web-remote-'));
    db = openDb(join(dir, 'web.db'));
  });
  after(async () => {
    for (const s of servers) await new Promise<void>((resolve) => s.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('asks for the password only to requests coming through the tunnel', async () => {
    const base = await start(AUTH);
    assert.equal((await fetch(`${base}/api/catalog`)).status, 200); // home network
    const remote = { 'cf-connecting-ip': '203.0.113.7' };
    const refused = await fetch(`${base}/api/catalog`, { headers: remote });
    assert.equal(refused.status, 401);
    assert.match(refused.headers.get('www-authenticate') ?? '', /^Basic realm="Pompa di calore"/);
    assert.equal((await fetch(`${base}/api/catalog`, { headers: { ...remote, authorization: basic('pdc', 'wrong') } })).status, 401);
    assert.equal((await fetch(`${base}/api/catalog`, { headers: { ...remote, authorization: basic('pdc', AUTH.password) } })).status, 200);
    // Also writes (notes) need the password.
    const note = await fetch(`${base}/api/notes`, { method: 'POST', headers: remote, body: '{"text":"x"}' });
    assert.equal(note.status, 401);
  });

  it('lets through remote requests with a valid Cloudflare Access token, without the password', async () => {
    const access = { verify: async (t: string) => (t === 'valid.access.token' ? 'me@example.com' : null) };
    const store = new Store(db, CATALOG, new TimeKeeper(() => true), { maxPendingSec: 3600 });
    const acquisition = { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition;
    const server = createWebServer({ db, store, acquisition, catalog: CATALOG, timeKeeper: new TimeKeeper(() => true), staticDir: dir, log: silentLogger, access });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const remote = { 'cf-connecting-ip': '203.0.113.7' };
    assert.equal((await fetch(`${base}/api/catalog`, { headers: { ...remote, 'cf-access-jwt-assertion': 'valid.access.token' } })).status, 200);
    assert.equal((await fetch(`${base}/api/catalog`, { headers: { ...remote, cookie: 'CF_Authorization=valid.access.token' } })).status, 200);
    assert.equal((await fetch(`${base}/api/catalog`, { headers: { ...remote, 'cf-access-jwt-assertion': 'forged.access.token' } })).status, 403);
    assert.equal((await fetch(`${base}/api/catalog`, { headers: remote })).status, 403);
    assert.equal((await fetch(`${base}/api/catalog`)).status, 200); // home network
  });

  it('refuses every remote request when no password is configured', async () => {
    const base = await start();
    assert.equal((await fetch(`${base}/api/catalog`)).status, 200);
    const r = await fetch(`${base}/api/catalog`, { headers: { 'cf-connecting-ip': '203.0.113.7', authorization: basic('pdc', 'anything') } });
    assert.equal(r.status, 403);
  });
});

describe('runHourlyAggregation', () => {
  it('aggregates complete hours, is idempotent and picks up rows written late', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pdc-hourly-'));
    const db = openDb(join(dir, 'h.db'));
    try {
      new Store(db, CATALOG, new TimeKeeper(() => true), { maxPendingSec: 60 });
      const insert = db.prepare('INSERT INTO process (ts, flowTemp) VALUES (?, ?)');
      const h0 = 1_794_520_800; // a whole hour
      for (let m = 0; m < 120; m++) insert.run(h0 + m * 60, m < 60 ? 24 : 26);
      assert.equal(runHourlyAggregation(db, ['flowTemp'], h0 + 2 * 3600 + 300), 2);
      assert.equal(runHourlyAggregation(db, ['flowTemp'], h0 + 2 * 3600 + 300), 1); // only the last hour is recomputed

      insert.run(h0 + 3600 + 59 * 60 + 30, 30); // late row in the second hour
      runHourlyAggregation(db, ['flowTemp'], h0 + 2 * 3600 + 600);
      const second = db.prepare('SELECT max, count FROM hourly WHERE hour = ?').get(h0 + 3600) as { max: number; count: number };
      assert.deepEqual({ ...second }, { max: 30, count: 61 });
      // The current, incomplete hour is never aggregated.
      assert.equal(db.prepare('SELECT count(*) AS n FROM hourly WHERE hour >= ?').get(h0 + 2 * 3600)!['n'], 0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
