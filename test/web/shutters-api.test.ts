import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { HomeShutters } from '../../src/control/shutters.ts';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import { createWebServer } from '../../src/web/server.ts';
import { FakeTahoma } from '../support/fake-tahoma.ts';

const JSON_TYPE = { 'content-type': 'application/json' };

describe('shutters API', () => {
  let dir: string;
  let db: Db;
  let box: FakeTahoma;
  let boxPort: number;
  let servers: Server[];

  async function serve(control: boolean | null, token = box.token): Promise<string> {
    const tk = new TimeKeeper(() => true);
    const server = createWebServer({
      db,
      store: new Store(db, {}, tk, { maxPendingSec: 3600 }),
      acquisition: { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition,
      catalog: {},
      timeKeeper: tk,
      staticDir: tmpdir(),
      log: silentLogger,
      watchAccess: { verify: async (t) => (t === 'watch' ? 'orologio' : null) },
      ...(control === null ? {} : { shutters: new HomeShutters(db, { host: '127.0.0.1', httpPort: boxPort, token }, control, silentLogger) }),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/shutters`;
  }
  const get = async (url: string) => (await (await fetch(url)).json()) as any;
  const post = async (url: string, body: unknown, headers: Record<string, string> = JSON_TYPE) => {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-shutters-api-'));
    db = openDb(join(dir, 's.db'));
    box = new FakeTahoma();
    boxPort = await box.start();
    servers = [];
  });
  afterEach(async () => {
    for (const s of servers) {
      s.closeAllConnections();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    await box.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists the shutters without the box's PIN, moves one and says when", async () => {
    const url = await serve(true);
    const before = await get(url);
    assert.deepEqual([before.available, before.control, before.shutters.length], [true, true, 3]);
    assert.ok(!JSON.stringify(before).includes('0000-0000'));
    const moved = await post(url, { shutter: '102', move: 'close' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.last.move, 'close');
    assert.deepEqual((await get(url)).shutters[0].last, moved.body.last);
    assert.equal(box.executions.length, 1);
  });

  it('refuses what is not a command, a shutter it does not know and another site', async () => {
    const url = await serve(true);
    assert.equal((await post(url, { shutter: '102', move: 'openConfiguration' })).status, 400);
    assert.equal((await post(url, { shutter: '202', move: 'open' })).status, 404, 'the awning');
    assert.equal((await post(url, { shutter: '102', move: 'open' }, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post(url, { shutter: '102', move: 'open' }, { ...JSON_TYPE, 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.deepEqual(box.executions, []);
  });

  it('only lists them without TAHOMA_SHUTTERS_CONTROL=on, and has none without a TaHoma', async () => {
    const listed = await serve(false);
    assert.equal((await get(listed)).control, false);
    assert.equal((await post(listed, { shutter: '102', move: 'open' })).status, 404);
    assert.deepEqual(await get(await serve(null)), { available: false, control: false, shutters: [] });
    assert.deepEqual(box.executions, []);
  });

  it("is closed to the watch's token", async () => {
    const url = await serve(true);
    const remote = { 'cf-connecting-ip': '203.0.113.7', 'cf-access-jwt-assertion': 'watch' };
    assert.equal((await fetch(url, { headers: remote })).status, 403);
    assert.equal((await fetch(url, { method: 'POST', headers: { ...JSON_TYPE, ...remote }, body: JSON.stringify({ shutter: '102', move: 'open' }) })).status, 403);
    assert.deepEqual(box.executions, []);
  });

  it('says whether the token is no longer good or the box does not answer', async () => {
    const r = await fetch(await serve(true, 'old'));
    assert.deepEqual([r.status, /token: va rigenerato/.test(((await r.json()) as any).error)], [502, true]);
    const url = await serve(true);
    await box.stop();
    const moved = await post(url, { shutter: '102', move: 'open' });
    assert.deepEqual([moved.status, moved.body.error], [502, 'Il TaHoma non risponde']);
  });
});
