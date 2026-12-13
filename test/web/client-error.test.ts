import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import type { Logger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import { createWebServer } from '../../src/web/server.ts';

describe('web server, errors of the dashboard in the browser', () => {
  let dir: string;
  let db: Db;
  let server: Server;
  let base: string;
  const logged: { level: string; message: string; data?: Record<string, unknown> }[] = [];
  const log: Logger = (level, message, data) => logged.push({ level, message, ...(data ? { data } : {}) });

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-client-error-'));
    mkdirSync(join(dir, 'dist'));
    db = openDb(join(dir, 'web.db'));
    const tk = new TimeKeeper(() => true);
    const acquisition = { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition;
    server = createWebServer({ db, store: new Store(db, {}, tk, { maxPendingSec: 3600 }), acquisition, catalog: {}, timeKeeper: tk, staticDir: join(dir, 'dist'), log });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes the error to the log, cut to size, and stores nothing', async () => {
    const r = await fetch(`${base}/api/client-error`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'user-agent': 'Telefono/1.0' },
      body: JSON.stringify({ message: 'x'.repeat(500), source: 'app.js:1:2', stack: 'Error\n  at f', href: '/#/energia', started: true }),
    });
    assert.equal(r.status, 200);
    const entry = logged.find((l) => l.message === 'dashboard error in the browser')!;
    assert.equal(entry.level, 'warn');
    assert.equal((entry.data!['message'] as string).length, 300);
    assert.equal(entry.data!['source'], 'app.js:1:2');
    assert.equal(entry.data!['started'], true);
    assert.equal(entry.data!['userAgent'], 'Telefono/1.0');
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n, 0);
  });

  it('logs at most a few errors a minute', async () => {
    const before = logged.length;
    for (let i = 0; i < 30; i++) await fetch(`${base}/api/client-error`, { method: 'POST', body: '{"message":"ancora"}' });
    assert.ok(logged.length - before <= 20, `${logged.length - before} logged`);
  });
});
