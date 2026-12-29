import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition, Health } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { tariffConfig } from '../../src/config.ts';
import { silentLogger } from '../../src/log.ts';
import { storeScan, type ScanResult } from '../../src/offers/scan.ts';
import { storeQuarters } from '../../src/solaredge/sync.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { insertEvent } from '../../src/store/queries.ts';
import { Store } from '../../src/store/store.ts';
import { DHW_DEVICE, RADIATOR_DEVICE, storePlugReading, type PlugStatus } from '../../src/tuya/reader.ts';
import { overviewAnswer, type OverviewDeps } from '../../src/web/overview.ts';
import { createWebServer } from '../../src/web/server.ts';

// Thursday 10 December 2026, 15:07 in Rome (14:07 UTC): today starts at 23:00 UTC of the 9th.
const NOW = Date.UTC(2026, 11, 10, 14, 7) / 1000;
const TODAY = Date.UTC(2026, 11, 9, 23) / 1000;
const YESTERDAY = TODAY - 86_400;
const HEALTHY: Health = { ok: true, clockSynced: true, busDown: false, lastSuccessAgeSec: 30, lastFlushError: null };
const quarter = (ts: number, importWh: number, pvWh = 0) => ({ ts, pvWh, importWh, exportWh: 0, chargeWh: 0, dischargeWh: 0, batteryWh: 0, batterySoe: 0.5 });

describe('overview', () => {
  let dir: string;
  let db: Db;
  const tariff = tariffConfig({ TARIFF_ENERGY_EUR_KWH: '0.20', TARIFF_VAT: '0.10' })!;

  const deps = (over: Partial<OverviewDeps> = {}): OverviewDeps => ({
    db,
    health: HEALTHY,
    process: { ts: NOW - 30, values: { electricPower: 1.2, outdoorTemp: 5 } },
    pending: [],
    solar: { energy: { db, waterHeater: true, radiator: true, tariff: { current: () => tariff, regulatedUntil: () => null } }, authorized: true },
    cars: [],
    plugs: { dhw: { lastReadingTs: NOW - 60, lastReading: { powerW: 400, voltageV: 230, currentA: 1.7 }, failuresInARow: 0, lastError: null } },
    ...over,
  });

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-overview-'));
    db = openDb(join(dir, 'o.db'));
    // House: 400 Wh from the grid every quarter, yesterday from midnight and today until 12:00 (SolarEdge is late).
    const quarters = [];
    for (let ts = YESTERDAY; ts < TODAY + 13 * 3600; ts += 900) quarters.push(quarter(ts, 400, ts >= TODAY ? 100 : 0));
    storeQuarters(db, quarters);
    // Water heater: 1 kW for an hour yesterday at 10:00 and today at 10:00 and 14:00 (local).
    for (const start of [YESTERDAY + 10 * 3600, TODAY + 10 * 3600, TODAY + 14 * 3600]) {
      for (let ts = start; ts < start + 3600; ts += 60) storePlugReading(db, DHW_DEVICE, ts, { powerW: 1000, voltageV: 230, currentA: 4.3 });
      storePlugReading(db, DHW_DEVICE, start + 3600, { powerW: 0, voltageV: 230, currentA: 0 });
    }
    insertEvent(db, 'anomaly', NOW - 3 * 3600, { kind: 'short_cycle' }, NOW - 3 * 3600 + 600);
    insertEvent(db, 'anomaly', NOW - 2 * 3600, { kind: 'short_cycle' }, NOW - 2 * 3600 + 600);
    insertEvent(db, 'anomaly', NOW - 3 * 86_400, { kind: 'heater_on' }, NOW - 3 * 86_400 + 600);
    insertEvent(db, 'cycle', NOW - 600, {});
    insertEvent(db, 'deploy', NOW - 500, { version: 'abc' });
    insertEvent(db, 'note', NOW - 400, { text: 'ciao' });
  });

  after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('compares today with yesterday up to the same time, for the house up to its last quarter', () => {
    const a = overviewAnswer(deps(), NOW);
    assert.equal(a.today, TODAY);
    assert.equal(a.house!.until, TODAY + 13 * 3600, 'the end of the last quarter that arrived');
    assert.equal(a.house!.today!.quarters, 52);
    assert.equal(a.house!.yesterday!.quarters, 52, 'yesterday cut at 13:00 too');
    assert.ok(Math.abs(a.house!.today!.importKwh - 52 * 0.4) < 1e-9);
    assert.ok(Math.abs(a.house!.today!.pvKwh - 5.2) < 1e-9);
    assert.ok(Math.abs(a.house!.today!.eur! - 52 * 0.4 * 0.2 * 1.1) < 1e-9);
  });

  it('counts the water heater today and yesterday at the same time', () => {
    const a = overviewAnswer(deps(), NOW);
    assert.ok(Math.abs(a.dhw!.todayKwh - 2) < 0.05, `today ${a.dhw!.todayKwh}`);
    assert.ok(Math.abs(a.dhw!.yesterdayKwh - 1) < 0.05, `yesterday ${a.dhw!.yesterdayKwh}`);
    assert.equal(a.dhw!.powerW, 400);
  });

  it('gives the last 24 hours in hourly bars', () => {
    const bars = overviewAnswer(deps(), NOW).last24h!.bars;
    assert.ok(bars.every((b) => b.ts >= NOW - 25 * 3600 && b.ts % 3600 === 0));
    assert.equal(bars.at(-1)!.ts, TODAY + 12 * 3600);
  });

  it('is in order with nothing wrong but the anomalies of the last 24 hours, one line per kind', () => {
    const a = overviewAnswer(deps(), NOW);
    assert.deepEqual(a.problems, [{ kind: 'anomaly', anomaly: 'short_cycle', count: 2, lastTs: NOW - 2 * 3600 + 600 }]);
  });

  it('lists the bus, the clock, SolarEdge and the plugs when they fail', () => {
    const silent: PlugStatus = { lastReadingTs: NOW - 3600, lastReading: null, failuresInARow: 60, lastError: 'timeout' };
    const a = overviewAnswer(
      deps({
        health: { ok: false, clockSynced: false, busDown: true, lastSuccessAgeSec: 900, lastFlushError: null },
        plugs: { dhw: silent, recirc: { ...silent, lastReadingTs: null } },
      }),
      NOW + 6 * 3600,
    );
    const kinds = a.problems.map((p) => (p.kind === 'plug' ? `plug:${p.device}` : p.kind));
    assert.deepEqual(kinds, ['bus_down', 'clock', 'anomaly', 'plug:dhw', 'plug:recirc', 'solar_stale']);
    assert.deepEqual(overviewAnswer(deps({ solar: { ...deps().solar!, authorized: false } }), NOW).problems.at(-1), { kind: 'solar_unauthorized' });
  });

  it('takes the last stored reading of a plug the app has not read yet since it started', () => {
    storePlugReading(db, 'recirc', NOW - 120, { powerW: 0, voltageV: 230, currentA: 0 });
    const fresh: PlugStatus = { lastReadingTs: null, lastReading: null, failuresInARow: 0, lastError: null };
    const a = overviewAnswer(deps({ plugs: { dhw: fresh, recirc: fresh } }), NOW);
    assert.deepEqual(a.problems.map((p) => p.kind), ['anomaly'], 'readings a minute old: no problem');
    assert.equal(a.dhw!.lastReadingTs, TODAY + 15 * 3600, 'the last stored reading of the water heater');
    assert.equal(a.dhw!.powerW, 0);
    const later = overviewAnswer(deps({ plugs: { dhw: fresh, recirc: fresh } }), NOW + 3600);
    assert.deepEqual(later.problems.filter((p) => p.kind === 'plug').map((p) => p.kind === 'plug' && p.lastReadingTs), [TODAY + 15 * 3600, NOW - 120]);
    assert.equal(later.dhw!.powerW, null, 'an old reading is not "now"');
  });

  it('shows the electric radiator, with nothing to compare on its first day, and its part of the spending', () => {
    const status: PlugStatus = { lastReadingTs: NOW - 60, lastReading: { powerW: 500, voltageV: null, currentA: null, on: true }, failuresInARow: 0, lastError: null };
    assert.equal(overviewAnswer(deps(), NOW).radiator, null, 'not configured');
    const eurBefore = overviewAnswer(deps(), NOW).house!.today!.eur!;
    for (let ts = TODAY + 8 * 3600; ts < TODAY + 10 * 3600; ts += 60) storePlugReading(db, RADIATOR_DEVICE, ts, { powerW: 500, voltageV: null, currentA: null });
    const a = overviewAnswer(deps({ plugs: { ...deps().plugs, radiator: status } }), NOW);
    assert.equal(a.radiator!.powerW, 500);
    assert.equal(a.radiator!.on, true);
    assert.ok(Math.abs(a.radiator!.todayKwh - 1) < 0.01, `today ${a.radiator!.todayKwh}`);
    assert.equal(a.radiator!.yesterdayKwh, null, 'no readings yesterday: not zero');
    assert.ok(Math.abs(a.house!.today!.eur! - eurBefore) < 1e-9, 'the total does not change, only its parts');
    assert.ok(a.last24h!.bars.some((b) => b.kwh.radiator > 0.4));
    const silent = overviewAnswer(deps({ plugs: { radiator: { ...status, lastReadingTs: NOW - 3600 } } }), NOW);
    assert.deepEqual(silent.problems.filter((p) => p.kind === 'plug'), [{ kind: 'plug', device: 'radiator', lastReadingTs: NOW - 3600 }]);
    assert.equal(silent.radiator!.powerW, null);
  });

  it('lists the 3 latest events a person cares about, not cycles or deploys', () => {
    const kinds = overviewAnswer(deps(), NOW).events.map((e) => e.kind);
    assert.deepEqual(kinds, ['note', 'anomaly', 'anomaly']);
  });

  it('sums up the latest offers scan', () => {
    assert.equal(overviewAnswer(deps(), NOW).offers, null);
    const offer = { name: 'Fissa', site: 'https://x', cost: { total: 1100 }, diff: -100, pct: -0.0833, withdrawalCharges: 'penale' };
    storeScan(db, { day: '2026-12-04', current: { total: 1200 }, counts: { compared: 300 }, best: [offer] } as unknown as ScanResult, NOW - 86_400);
    assert.deepEqual(overviewAnswer(deps(), NOW).offers, {
      at: NOW - 86_400,
      currentEur: 1200,
      compared: 300,
      best: { name: 'Fissa', site: 'https://x', eur: 1100, diff: -100, pct: -0.0833, withdrawalCharges: true },
    });
  });

  it('works without SolarEdge and without plugs', () => {
    const a = overviewAnswer(deps({ solar: null, plugs: {} }), NOW);
    assert.equal(a.house, null);
    assert.equal(a.last24h, null);
    assert.equal(a.dhw, null);
    assert.equal(a.radiator, null);
    assert.equal(a.waterHeater, false);
  });

  it('answers on /api/overview', async () => {
    mkdirSync(join(dir, 'dist'), { recursive: true });
    const tk = new TimeKeeper(() => true);
    const acquisition = { health: () => HEALTHY, latest: () => undefined } as unknown as Acquisition;
    const server: Server = createWebServer({ db, store: new Store(db, {}, tk, { maxPendingSec: 3600 }), acquisition, catalog: {}, timeKeeper: tk, staticDir: join(dir, 'dist'), log: silentLogger });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/overview`);
      const body = (await r.json()) as { house: unknown; problems: unknown[]; heatPump: { today: unknown } };
      assert.equal(r.status, 200);
      assert.equal(body.house, null);
      assert.ok(body.heatPump.today);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
