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
import { DHW_DEVICE, PlugReader, RECIRC_DEVICE, storePlugReading } from '../../src/tuya/reader.ts';
import { createWebServer } from '../../src/web/server.ts';

const NOW = Math.floor(Date.now() / 1000);
const START = Math.floor((NOW - 3 * 86_400) / 900) * 900;

describe('web server, water heater', () => {
  let dir: string;
  let db: Db;
  const servers: Server[] = [];
  let withPlug: string;
  let without: string;

  const listen = async (dhwPlug?: PlugReader, recircPlug?: PlugReader) => {
    const tk = new TimeKeeper(() => true);
    const store = new Store(db, {}, tk, { maxPendingSec: 3600 });
    const acquisition = { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition;
    const server = createWebServer({ db, store, acquisition, catalog: {}, timeKeeper: tk, staticDir: join(dir, 'dist'), log: silentLogger, ...(dhwPlug ? { plugs: { dhw: dhwPlug, ...(recircPlug ? { recirc: recircPlug } : {}) } } : {}) });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const get = async (base: string, path: string) => {
    const r = await fetch(base + path);
    return { status: r.status, body: (await r.json()) as any };
  };

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-web-dhw-'));
    mkdirSync(join(dir, 'dist'));
    db = openDb(join(dir, 'web.db'));
    // Three days of minute readings: 2 W, with a 30-minute 500 W cycle every 6 hours.
    for (let ts = START; ts < NOW - 60; ts += 60) {
      const running = (ts - START) % (6 * 3600) < 1800;
      storePlugReading(db, DHW_DEVICE, ts, { powerW: running ? 500 : 2, voltageV: 233, currentA: running ? 2.3 : 0.02 });
      // Recirculation pump: 5 minutes at 12 W every 2 hours.
      const pump = (ts - START) % 7200 < 300;
      storePlugReading(db, RECIRC_DEVICE, ts, { powerW: pump ? 12 : 0, voltageV: 235, currentA: pump ? 0.05 : 0 });
    }
    const reader = new PlugReader(db, DHW_DEVICE, { host: 'h', port: 1, deviceId: 'd', localKey: '0123456789abcdef', timeoutMs: 10 }, silentLogger, async () => {
      throw new Error('not used');
    });
    const recircReader = new PlugReader(db, RECIRC_DEVICE, { host: 'h', port: 1, deviceId: 'r', localKey: '0123456789abcdef', timeoutMs: 10 }, silentLogger, async () => {
      throw new Error('not used');
    });
    withPlug = await listen(reader, recircReader);
    without = await listen();
  });

  after(async () => {
    for (const s of servers) await new Promise<void>((resolve) => s.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers 404 without the plug settings', async () => {
    assert.equal((await get(without, '/api/dhw')).status, 404);
  });

  it('gives minute power and the figures of one day', async () => {
    // A whole day aligned with the simulated data (cycles every 6 h, pump every 2 h, both from START):
    // a window relative to now would cut a run at its start at some times of day.
    const r = await get(withPlug, `/api/dhw?from=${START + 86_400}&to=${START + 2 * 86_400}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.series.resolution, 'raw');
    assert.ok(r.body.series.ts.length >= 1400);
    assert.equal(r.body.summary.cycles.count, 4);
    assert.equal(r.body.summary.standbyW, 2);
    assert.equal(r.body.summary.heater.starts, 0);
    assert.equal(r.body.status.failuresInARow, 0);
    assert.equal(r.body.recirc.summary.starts, 12);
    assert.ok(r.body.recirc.summary.runs.every((run: { start: number; end: number }) => run.end - run.start === 300));
  });

  it('has no recirculation block without its plug', async () => {
    const onlyDhw = await listen(new PlugReader(db, DHW_DEVICE, { host: 'h', port: 1, deviceId: 'd', localKey: '0123456789abcdef', timeoutMs: 10 }, silentLogger));
    assert.equal((await get(onlyDhw, '/api/dhw')).body.recirc, null);
  });

  it('switches to quarter averages beyond two days', async () => {
    const r = await get(withPlug, `/api/dhw?from=${START}&to=${NOW}`);
    assert.equal(r.body.series.resolution, 'quarter');
    assert.ok(r.body.series.ts.every((t: number) => t % 900 === 0));
    // 12–13 cycles × 0.25 kWh (500 W for 30 min) + 2 W of standby for 3 days (0.14 kWh).
    assert.ok(r.body.summary.kwh > 3.0 && r.body.summary.kwh < 3.4, `${r.body.summary.kwh} kWh`);
    // And day by day, from local midnights, adding up to the period.
    const days = r.body.days as { ts: number; kwh: number; heaterKwh: number }[];
    assert.ok(days.length >= 3 && days.length <= 4, `${days.length} days`);
    assert.ok(days.slice(1).every((d) => new Date(d.ts * 1000).toLocaleTimeString('it-IT', { timeZone: 'Europe/Rome' }) === '00:00:00'));
    assert.ok(Math.abs(days.reduce((a, d) => a + d.kwh, 0) - r.body.summary.kwh) < 1e-9);
    assert.equal((await get(withPlug, '/api/dhw')).body.days, null, 'not over a day');
  });
});
