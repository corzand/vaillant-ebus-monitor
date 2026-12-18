import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { homeOffsetSec } from '../../src/analytics/time.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import type { Catalog } from '../../src/catalog/types.ts';
import { RecircController } from '../../src/control/recirc.ts';
import { silentLogger } from '../../src/log.ts';
import { DEFAULT_SETTINGS, LIMITS } from '../../src/recirc/settings.ts';
import { storeMotion, storePipeTemp } from '../../src/recirc/store.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';
import { Store } from '../../src/store/store.ts';
import { RECIRC_DEVICE, storePlugReading, type PlugReader } from '../../src/tuya/reader.ts';
import { createWebServer } from '../../src/web/server.ts';

const CATALOG: Catalog = {};
const NOW = Math.floor(Date.now() / 1000);
/** The last noon (home time) at least 3 hours ago: within the routine's hours whenever the tests run. */
const NOON = (() => {
  const local = NOW + homeOffsetSec(NOW);
  let noon = local - (local % 86_400) + 12 * 3600 - homeOffsetSec(NOW);
  if (noon > NOW - 3 * 3600) noon -= 86_400;
  return noon;
})();

/** At noon, a cold pipe and the old routine: 5 minutes on at a motion, the pipe rising after 3. */
function history(db: Db): void {
  const start = NOON;
  storePipeTemp(db, start - 600, 25);
  storeMotion(db, start);
  // The plug is read every minute.
  for (let s = 0; s < 300; s += 60) storePlugReading(db, RECIRC_DEVICE, start + s, { powerW: 7.5, voltageV: 230, currentA: 0.03 });
  for (const [s, t] of [[60, 24.8], [180, 25], [190, 25.2], [200, 25.4], [400, 30]] as const) storePipeTemp(db, start + s, t);
  storePlugReading(db, RECIRC_DEVICE, start + 300, { powerW: 0, voltageV: 230, currentA: 0 });
  // An hour later, a motion with the pipe still at 30 °C.
  storeMotion(db, start + 3600);
  // At 23:30 (home time; noon's offset holds that evening), a motion outside the routine's hours.
  storeMotion(db, start + 11.5 * 3600 < NOW ? start + 11.5 * 3600 : start - 12.5 * 3600);
}

async function serve(db: Db, recircControl?: RecircController): Promise<{ server: Server; base: string }> {
  const tk = new TimeKeeper(() => true);
  const store = new Store(db, CATALOG, tk, { maxPendingSec: 3600 });
  const acquisition = { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition;
  const server = createWebServer({
    db,
    store,
    acquisition,
    catalog: CATALOG,
    timeKeeper: tk,
    staticDir: tmpdir(),
    log: silentLogger,
    ...(recircControl ? { recircControl } : {}),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe('recirculation routine API', () => {
  let dir: string;
  let db: Db;
  let server: Server;
  let base: string;
  const commands: boolean[] = [];

  const post = async (path: string, body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) => {
    const r = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-recirc-api-'));
    db = openDb(join(dir, 'r.db'));
    history(db);
    const reader = { status: () => ({ lastReadingTs: null, lastReading: null, failuresInARow: 0, lastError: null }), exclusive: (fn: () => Promise<unknown>) => fn() };
    const control = new RecircController({
      db,
      plug: { host: 'h', port: 6668, deviceId: 'r', localKey: '0123456789abcdef', timeoutMs: 100 },
      reader: reader as unknown as PlugReader,
      motionStreaming: () => true,
      notifier: { send: async () => {} },
      log: silentLogger,
      switchFn: async (_c, on) => (commands.push(on), on),
    });
    ({ server, base } = await serve(db, control));
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('gives the settings, off at first, their limits and the state', async () => {
    const r = await fetch(`${base}/api/recirc`);
    assert.equal(r.status, 200);
    const body = (await r.json()) as any;
    assert.equal(body.available, true);
    assert.deepEqual(body.settings, DEFAULT_SETTINGS);
    assert.equal(body.settings.enabled, false);
    assert.deepEqual(body.defaults, DEFAULT_SETTINGS);
    assert.deepEqual(body.limits, LIMITS);
    assert.deepEqual(body.status, { enabled: false, running: null, pipeTemp: null, stuck: false });
  });

  it('saves valid settings, and only those, recording the change', async () => {
    const bad = await post('/api/recirc/settings', { maxSec: 10, startBelow: 50 });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /Parte sotto \(°C\): tra 20 e 40; Durata massima \(s\): tra 120 e 480/);
    const ok = await post('/api/recirc/settings', { enabled: true, maxSec: 240 });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.settings, { ...DEFAULT_SETTINGS, enabled: true, maxSec: 240 });
    const events = listEvents(db, 0, NOW + 3600, ['recirc_settings']);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0]!.data, { from: { maxSec: 300, enabled: false }, to: { maxSec: 240, enabled: true } });
    // Partial settings keep the rest.
    const off = await post('/api/recirc/settings', { enabled: false });
    assert.deepEqual(off.body.settings, { ...DEFAULT_SETTINGS, enabled: false, maxSec: 240 });
    assert.deepEqual(commands, [], 'no run: nothing switched');
  });

  it('refuses a change that is not a JSON request of the dashboard itself', async () => {
    const before = (await (await fetch(`${base}/api/recirc`)).json()) as any;
    const form = await post('/api/recirc/settings', { enabled: true }, { 'content-type': 'text/plain' });
    assert.equal(form.status, 415);
    const none = await fetch(`${base}/api/recirc/settings`, { method: 'POST', body: '{"enabled":true}' });
    assert.equal(none.status, 415);
    const cross = await post('/api/recirc/settings', { enabled: true }, { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' });
    assert.equal(cross.status, 403);
    const after = (await (await fetch(`${base}/api/recirc`)).json()) as any;
    assert.deepEqual(after.settings, before.settings);
  });

  it('previews other rules against the saved ones over the last hours', async () => {
    const r = await post('/api/recirc/simulate?hours=48', { startBelow: 31 });
    assert.equal(r.status, 200);
    assert.equal(r.body.hours, 48);
    assert.deepEqual(r.body.current.real, { runs: 1, minutes: 5 });
    assert.equal(r.body.current.motions, 'sensor');
    // Saved rules: one run, stopped after 3:10 by the rising pipe; the motion at 30 °C does not start it.
    assert.equal(r.body.current.runs, 1);
    assert.ok(Math.abs(r.body.current.minutes - 190 / 60) < 1e-9);
    assert.equal(r.body.current.skipped, 1);
    // Below 31 °C, the second motion starts it too (and the pipe never rises after: the longest run).
    assert.equal(r.body.proposed.runs, 2);
    assert.equal(r.body.proposed.skipped, 0);
    // The motion at 23:30 starts nothing: outside the hours; with all day, it does.
    assert.equal(r.body.current.offHours, 1);
    const allDay = await post('/api/recirc/simulate', { startBelow: 31, fromMin: 0, toMin: 0 });
    assert.equal(allDay.body.proposed.offHours, 0);
    assert.equal(allDay.body.proposed.runs, 3);
    const bad = await post('/api/recirc/simulate', { rises: 9 });
    assert.equal(bad.status, 400);
  });
});

describe('recirculation routine API without RECIRC_CONTROL', () => {
  it('says it is not available, refuses changes and still previews', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pdc-recirc-api-'));
    const db = openDb(join(dir, 'r.db'));
    history(db);
    const { server, base } = await serve(db);
    try {
      const body = (await (await fetch(`${base}/api/recirc`)).json()) as any;
      assert.equal(body.available, false);
      assert.equal(body.status, null);
      const save = await fetch(`${base}/api/recirc/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"enabled":true}' });
      assert.equal(save.status, 404);
      const preview = await fetch(`${base}/api/recirc/simulate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(preview.status, 200);
      assert.equal(((await preview.json()) as any).current.runs, 1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
