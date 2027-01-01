import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { AlarmControl } from '../../src/control/alarm.ts';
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

  async function serve(configured: boolean, control = false): Promise<void> {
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
      ...(control ? { alarmControl: new AlarmControl(alarm, { areas: true, gate: 0 }, log, 1) } : {}),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/alarm`;
  }
  const call = async (path: string, headers: Record<string, string>, method = 'GET', command: object = {}) => {
    const r = await fetch(base + path, { method, headers: method === 'POST' ? { ...JSON_TYPE, ...headers } : headers, ...(method === 'POST' ? { body: JSON.stringify(command) } : {}) });
    const text = await r.text();
    return { status: r.status, body: text.startsWith('{') ? (JSON.parse(text) as any) : null };
  };

  const again = async (configured: boolean, control = false): Promise<void> => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await serve(configured, control);
  };
  async function live(): Promise<any> {
    await call('/connect', LOGIN, 'POST');
    for (let i = 0; i < 200; i++) {
      const { body } = await call('', LOGIN);
      if (body.connection === 'live') return body;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return assert.fail('never live');
  }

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
    assert.deepEqual((await call('', LOGIN)).body, { available: true, locked: false, areasControl: false, gateOutput: null, connection: 'off', failure: null, panel: null, readTs: null });
    assert.equal(fake.sessions, 0);
    assert.equal((await call('/connect', LOGIN, 'POST')).body.connection, 'connecting');
    const body = await live();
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
    await again(false);
    assert.deepEqual((await call('', LOGIN)).body, { available: false });
    assert.equal((await call('/connect', LOGIN, 'POST')).status, 404);
  });

  it('sets and unsets an area for who has logged in, and says what the panel answered', async () => {
    await again(true, true);
    const set = { action: 'set', areas: [0] };
    assert.equal((await call('/areas', LOGIN, 'POST', set)).status, 409, 'not connected');
    assert.equal((await live()).areasControl, true);
    const done = await call('/areas', LOGIN, 'POST', set);
    assert.deepEqual([done.status, done.body.outcome, done.body.connection], [200, 'done', 'live']);
    assert.ok(['setting', 'set'].includes(done.body.panel.areas[0].state));
    assert.equal((await call('/areas', LOGIN, 'POST', { action: 'unset', areas: [0] })).body.outcome, 'done');
    assert.equal((await call('/areas', LOGIN, 'POST', { action: 'unset', areas: [1] })).status, 403, 'not of this user');
    assert.equal((await call('/areas', LOGIN, 'POST', { action: 'unset', areas: [7] })).status, 404);
    assert.equal((await call('/areas', LOGIN, 'POST', { action: 'open', areas: [0] })).status, 400);
  });

  it('takes commands from nobody else, and from nobody while they are off', async () => {
    const set = { action: 'set', areas: [0] };
    await live();
    assert.equal((await call('/areas', LOGIN, 'POST', set)).status, 404);
    await again(true, true);
    const others: Record<string, string>[] = [{}, WATCH, { 'cf-access-jwt-assertion': 'forged' }, { ...LOGIN, 'sec-fetch-site': 'cross-site' }];
    for (const who of others) assert.equal((await call('/areas', who, 'POST', set)).status, 403);
    assert.equal((await call('/areas', { ...LOGIN, 'content-type': 'text/plain' }, 'POST', set)).status, 415);
    for (const who of others) assert.equal((await call('/gate', who, 'POST', { output: 0 })).status, 403);
    assert.equal(fake.sent.length, 1, 'only the login');
  });

  it("presses the gate's button for who has logged in", async () => {
    assert.equal((await call('/gate', LOGIN, 'POST', { output: 0 })).status, 404, 'off');
    await again(true, true);
    assert.equal((await live()).gateOutput, 0);
    assert.equal((await call('/gate', LOGIN, 'POST', { output: 'x' })).status, 400);
    assert.equal((await call('/gate', LOGIN, 'POST', { output: 1 })).status, 404);
    assert.equal((await call('/gate', LOGIN, 'POST', { output: 0 })).status, 200);
    assert.equal((await call('/gate', LOGIN, 'POST', { output: 0 })).status, 409, 'again at once');
  });
});
