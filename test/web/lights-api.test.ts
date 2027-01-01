import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { HomeLights } from '../../src/control/lights.ts';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import { createWebServer } from '../../src/web/server.ts';
import { FakeHue } from '../support/fake-hue.ts';

const JSON_TYPE = { 'content-type': 'application/json' };

describe('lights API', () => {
  let dir: string;
  let db: Db;
  let hue: FakeHue;
  let servers: Server[];

  async function serve(control: boolean | null): Promise<string> {
    const tk = new TimeKeeper(() => true);
    const config = { host: '127.0.0.1', httpPort: huePort, key: hue.key };
    const server = createWebServer({
      db,
      store: new Store(db, {}, tk, { maxPendingSec: 3600 }),
      acquisition: { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition,
      catalog: {},
      timeKeeper: tk,
      staticDir: tmpdir(),
      log: silentLogger,
      watchAccess: { verify: async (token) => (token === 'watch' ? 'orologio' : null) },
      ...(control === null ? {} : { lights: new HomeLights(config, control, silentLogger) }),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/lights`;
  }
  const post = async (url: string, body: unknown, headers: Record<string, string> = JSON_TYPE) => {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  let huePort: number;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-lights-'));
    db = openDb(join(dir, 'l.db'));
    hue = new FakeHue();
    huePort = await hue.start();
    servers = [];
  });
  afterEach(async () => {
    for (const s of servers) {
      s.closeAllConnections();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    await hue.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('shows the rooms and carries out a command', async () => {
    const url = await serve(true);
    const shown = (await (await fetch(url)).json()) as any;
    assert.deepEqual([shown.available, shown.control, shown.rooms.length], [true, true, 3]);
    assert.deepEqual(await post(url, { light: 'l1', on: false }), { status: 200, body: { result: 'done' } });
    assert.equal(hue.lights['l1']!.on, false);
  });

  it('refuses what is not a command, a target it does not know and another site', async () => {
    const url = await serve(true);
    assert.equal((await post(url, { light: 'l1', brightness: 200 })).status, 400);
    assert.equal((await post(url, { light: 'nope', on: true })).status, 404);
    assert.equal((await post(url, { light: 'l1', on: false }, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post(url, { light: 'l1', on: false }, { ...JSON_TYPE, 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.deepEqual(hue.changes, []);
  });

  it('is only shown without HUE_LIGHTS_CONTROL=on, and empty without a bridge', async () => {
    const shown = await serve(false);
    assert.equal(((await (await fetch(shown)).json()) as any).control, false);
    assert.equal((await post(shown, { light: 'l1', on: false })).status, 404);
    assert.deepEqual(hue.changes, []);
    const none = await serve(null);
    assert.deepEqual(await (await fetch(none)).json(), { available: false, control: false, rooms: [] });
    assert.equal((await post(none, { light: 'l1', on: false })).status, 404);
  });

  it("is closed to the watch's token", async () => {
    const url = await serve(true);
    const remote = { 'cf-connecting-ip': '203.0.113.7', 'cf-access-jwt-assertion': 'watch' };
    assert.equal((await fetch(url, { headers: remote })).status, 403);
    assert.equal((await fetch(url, { method: 'POST', headers: { ...JSON_TYPE, ...remote }, body: JSON.stringify({ light: 'l1', on: false }) })).status, 403);
    assert.deepEqual(hue.changes, []);
  });

  it('says so when the bridge does not answer', async () => {
    const url = await serve(true);
    await hue.stop();
    const r = await fetch(url);
    assert.equal(r.status, 502);
    assert.match(((await r.json()) as any).error, /Bridge Hue non risponde/);
    assert.equal((await post(url, { light: 'l1', on: false })).status, 502);
  });
});
