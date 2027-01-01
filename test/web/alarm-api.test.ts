import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import type { Logger } from '../../src/log.ts';
import { HomeAlarm } from '../../src/pyronix/alarm.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import { createWebServer } from '../../src/web/server.ts';
import { FakePyronix } from '../support/fake-pyronix.ts';

const JSON_TYPE = { 'content-type': 'application/json' };
const LOGIN = { 'cf-connecting-ip': '203.0.113.7', 'cf-access-jwt-assertion': 'me' };
const WATCH = { 'cf-connecting-ip': '203.0.113.7', 'cf-access-jwt-assertion': 'watch' };

describe('alarm API', () => {
  let dir: string;
  let db: Db;
  let fake: FakePyronix;
  let alarm: HomeAlarm;
  let server: Server;
  let base: string;
  const logged: string[] = [];
  const log: Logger = (level, message, data) => void logged.push(JSON.stringify([level, message, data]));

  async function serve(configured: boolean): Promise<void> {
    const tk = new TimeKeeper(() => true);
    server = createWebServer({
      db,
      store: new Store(db, {}, tk, { maxPendingSec: 3600 }),
      acquisition: { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition,
      catalog: {},
      timeKeeper: tk,
      staticDir: tmpdir(),
      log,
      access: { verify: async (t) => (t === 'me' ? 'me@example.org' : null) },
      watchAccess: { verify: async (t) => (t === 'watch' ? 'orologio' : null) },
      ...(configured ? { alarm } : {}),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/alarm`;
  }
  const call = async (path: string, headers: Record<string, string>, method = 'GET') => {
    const r = await fetch(base + path, { method, headers: method === 'POST' ? { ...JSON_TYPE, ...headers } : headers, ...(method === 'POST' ? { body: '{}' } : {}) });
    const text = await r.text();
    return { status: r.status, body: text.startsWith('{') ? (JSON.parse(text) as any) : null };
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-alarm-api-'));
    db = openDb(join(dir, 'a.db'));
    logged.length = 0;
    fake = new FakePyronix();
    const url = await fake.start();
    alarm = new HomeAlarm({ systemId: fake.systemId, appPassword: fake.appPassword, userCode: fake.userCode, deviceName: 'Casa', url }, log);
    await serve(true);
  });
  afterEach(async () => {
    alarm.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fake.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('shows the alarm to who has logged in, once asked to connect', async () => {
    assert.deepEqual((await call('', LOGIN)).body, { available: true, locked: false, connection: 'off', failure: null, panel: null, readTs: null });
    assert.equal(fake.sessions, 0);
    assert.equal((await call('/connect', LOGIN, 'POST')).body.connection, 'connecting');
    let body: any;
    for (let i = 0; i < 200 && body?.connection !== 'live'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      body = (await call('', LOGIN)).body;
    }
    assert.equal(body.connection, 'live');
    assert.equal(body.panel.areas.length, 2);
    const everything = JSON.stringify(body) + logged.join('');
    for (const secret of [fake.appPassword, fake.userCode, fake.systemId]) assert.ok(!everything.includes(secret), 'a secret in the answer or in the log');
  });

  it('tells the home network, which has no login, only that there is one', async () => {
    assert.deepEqual((await call('', {})).body, { available: true, locked: true });
    assert.equal((await call('/connect', {}, 'POST')).status, 403);
    assert.deepEqual((await call('', { 'cf-access-jwt-assertion': 'forged' })).body, { available: true, locked: true });
    assert.equal(fake.sessions, 0);
  });

  it("is closed to the watch's token and to another site", async () => {
    assert.equal((await call('', WATCH)).status, 403);
    assert.equal((await call('/connect', WATCH, 'POST')).status, 403);
    assert.equal((await call('/connect', { ...LOGIN, 'sec-fetch-site': 'cross-site' }, 'POST')).status, 403);
    assert.equal(fake.sessions, 0);
  });

  it('is not there without PYRONIX_*', async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await serve(false);
    assert.deepEqual((await call('', LOGIN)).body, { available: false });
    assert.equal((await call('/connect', LOGIN, 'POST')).status, 404);
  });
});
