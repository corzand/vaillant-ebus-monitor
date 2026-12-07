import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Acquisition } from '../../src/acquisition/acquisition.ts';
import { BusMonitor } from '../../src/acquisition/bus-monitor.ts';
import { Poller } from '../../src/acquisition/poller.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import type { Catalog } from '../../src/catalog/types.ts';
import { EbusdClient } from '../../src/ebusd/client.ts';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import { FakeClocks, FakeEbusd } from '../support/fake-ebusd.ts';

const NOW = Date.UTC(2026, 10, 13, 6, 0) / 1000;

const CATALOG: Catalog = {
  flowTemp: { group: 'process', label: 'Mandata', unit: '°C', source: { circuit: 'hmu', message: 'Status01', field: 'flow' }, verified: true },
  returnTemp: { group: 'process', label: 'Ritorno', unit: '°C', source: { circuit: 'hmu', message: 'Status01', field: 'return' }, verified: true },
  compressorModulation: { group: 'process', label: 'Modulazione', unit: '%', source: { circuit: 'hmu', message: 'Util' }, verified: true },
  heatCurve: { group: 'parameter', label: 'Curva', unit: '', source: { circuit: '700', message: 'Hc1HeatCurve' }, verified: true },
  compressorStarts: { group: 'counter', label: 'Avvii', unit: '', source: { circuit: 'hmu', message: 'Starts' }, verified: true },
};

describe('acquisition end to end: fake ebusd → poller → store → SQLite', () => {
  const fake = new FakeEbusd();
  const clocks = new FakeClocks(NOW * 1000);
  const tk = new TimeKeeper(() => clocks.synced, () => clocks.wallMs, () => clocks.monoMs);
  let dir: string;
  let db: Db;
  let acq: Acquisition;

  const tick = async () => {
    await acq.processTick();
    clocks.advance(60);
  };
  const all = (sql: string) => db.prepare(sql).all() as Record<string, unknown>[];

  before(async () => {
    const url = await fake.start();
    fake.set('hmu', 'Status01', { flow: 25, return: 21 });
    fake.set('hmu', 'Util', { percent: 1 });
    fake.set('700', 'Hc1HeatCurve', { curve: 0.2 });
    fake.set('hmu', 'Starts', { count: 7555 });
    dir = mkdtempSync(join(tmpdir(), 'pdc-int-'));
    db = openDb(join(dir, 'int.db'));
    const store = new Store(db, CATALOG, tk, { maxPendingSec: 86_400 });
    // No real wait before reading again the messages of a silent device.
    const poller = new Poller(new EbusdClient(url, 200), CATALOG, tk, { sleep: async () => {} });
    acq = new Acquisition(
      { poller, store, bus: new BusMonitor(3), timeKeeper: tk, log: silentLogger },
      { processIntervalSec: 60, counterIntervalSec: 900, flushIntervalSec: 300 },
    );
  });
  after(async () => {
    await fake.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores one row per minute and the counters', async () => {
    await tick();
    fake.set('hmu', 'Status01', { flow: 26, return: 21.5 });
    await tick();
    await acq.counterTick();
    acq.flush();
    assert.deepEqual(all('SELECT ts, flowTemp, returnTemp, compressorModulation FROM process ORDER BY ts').map((r) => ({ ...r })), [
      { ts: NOW, flowTemp: 25, returnTemp: 21, compressorModulation: 1 },
      { ts: NOW + 60, flowTemp: 26, returnTemp: 21.5, compressorModulation: 1 },
    ]);
    assert.equal(all('SELECT compressorStarts FROM counters')[0]?.['compressorStarts'], 7555);
    assert.equal(acq.health().ok, true);
  });

  it('records a parameter change within the same minute', async () => {
    fake.set('700', 'Hc1HeatCurve', { curve: 0.25 });
    await tick();
    const change = all(`SELECT data FROM events WHERE kind = 'setting_change'`);
    assert.deepEqual(JSON.parse(String(change[0]?.['data'])), { key: 'heatCurve', from: 0.2, to: 0.25 });
  });

  it('records a bus outage once ebusd answers again, and keeps the gap as a gap', async () => {
    acq.flush();
    const rowsBefore = all('SELECT ts FROM process').length;
    fake.mode = 'error';
    const outageStart = clocks.wallMs / 1000; // time of the first failed tick
    for (let i = 0; i < 4; i++) await tick();
    assert.equal(acq.health().busDown, true);
    // Last answer 4 minutes ago, more than 3 intervals: /health must report the problem.
    assert.equal(acq.health().ok, false);
    fake.mode = 'ok';
    await tick();
    acq.flush();

    const outage = all(`SELECT ts, ts_end, data FROM events WHERE kind = 'bus_down'`);
    assert.equal(outage.length, 1);
    assert.equal(outage[0]?.['ts'], outageStart);
    assert.equal(outage[0]?.['ts_end'], outageStart + 4 * 60);
    // Failed rounds are stored as rows of nulls: the gap stays visible, nothing is interpolated.
    const failedRows = all(`SELECT flowTemp FROM process WHERE ts >= ${outageStart} AND ts < ${outageStart + 240}`);
    assert.equal(failedRows.length, 4);
    assert.ok(failedRows.every((r) => r['flowTemp'] === null));
    assert.equal(all('SELECT ts FROM process').length, rowsBefore + 5);
  });

  it('treats a missing bus signal as an outage', async () => {
    fake.signal = false;
    for (let i = 0; i < 3; i++) await tick();
    assert.equal(acq.health().busDown, true);
    fake.signal = true;
    await tick();
    assert.equal(acq.health().busDown, false);
  });

  it('does not treat messages unknown to ebusd as an outage', async () => {
    fake.remove('hmu', 'Status01');
    fake.remove('hmu', 'Util');
    for (let i = 0; i < 4; i++) await tick();
    assert.equal(acq.health().busDown, false);
    fake.set('hmu', 'Status01', { flow: 25, return: 21 });
    fake.set('hmu', 'Util', { percent: 1 });
  });

  it('skips a tick while the previous one is still running', async () => {
    fake.mode = 'hang';
    const slow = acq.processTick(); // waits for the 200 ms client timeouts
    const start = performance.now();
    await acq.processTick(); // must return immediately
    assert.ok(performance.now() - start < 100);
    await slow;
    fake.mode = 'ok';
  });

  it('reports a failing flush in the health check', async () => {
    const broken = openDb(join(dir, 'broken.db'));
    const brokenAcq = new Acquisition(
      { poller: new Poller(new EbusdClient('http://127.0.0.1:1', 100), CATALOG, tk), store: new Store(broken, CATALOG, tk, { maxPendingSec: 60 }), bus: new BusMonitor(3), timeKeeper: tk, log: silentLogger },
      { processIntervalSec: 60, counterIntervalSec: 900, flushIntervalSec: 300 },
    );
    await brokenAcq.processTick();
    broken.close();
    brokenAcq.flush();
    assert.notEqual(brokenAcq.health().lastFlushError, null);
    assert.equal(brokenAcq.health().ok, false);
  });

  it('only ever sent GET requests to ebusd', () => {
    assert.ok(fake.requests.length > 0);
    assert.ok(fake.requests.every((r) => r.method === 'GET' && r.url.startsWith('/data/')));
  });
});
