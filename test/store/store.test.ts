import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RoundResult } from '../../src/acquisition/poller.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import type { Catalog, MetricGroup } from '../../src/catalog/types.ts';
import { openDb, syncColumns, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import { FakeClocks } from '../support/fake-ebusd.ts';

const NOW = Date.UTC(2026, 10, 13, 6, 0) / 1000;

const CATALOG: Catalog = {
  flowTemp: { group: 'process', label: 'Mandata', unit: '°C', source: { circuit: 'hmu', message: 'Flow' }, verified: true },
  returnTemp: { group: 'process', label: 'Ritorno', unit: '°C', source: { circuit: 'hmu', message: 'Return' }, verified: true },
  heatCurve: { group: 'parameter', label: 'Curva', unit: '', source: { circuit: '700', message: 'Curve' }, verified: true },
  compressorStarts: { group: 'counter', label: 'Avvii', unit: '', source: { circuit: 'hmu', message: 'Starts' }, verified: true },
};

describe('Store', () => {
  let dir: string;
  let db: Db;
  let clocks: FakeClocks;
  let tk: TimeKeeper;

  const round = (group: MetricGroup, values: Record<string, number | null>): RoundResult => ({
    group,
    stamp: tk.stamp(),
    values,
    requests: 1,
    failedRequests: 0,
    transportFailures: 0,
    retried: 0,
    recovered: 0,
    signal: true,
    problems: [],
  });
  const store = (maxPendingSec = 86_400) => new Store(db, CATALOG, tk, { maxPendingSec });
  const rows = (sql: string) => db.prepare(sql).all() as Record<string, unknown>[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-store-'));
    db = openDb(join(dir, 'test.db'));
    clocks = new FakeClocks(NOW * 1000);
    tk = new TimeKeeper(() => clocks.synced, () => clocks.wallMs, () => clocks.monoMs);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('uses WAL and creates one column per metric of the group', () => {
    store();
    assert.equal((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode, 'wal');
    const cols = (t: string) => rows(`PRAGMA table_info(${t})`).map((c) => c['name']);
    assert.deepEqual(cols('process'), ['ts', 'flowTemp', 'returnTemp']);
    assert.deepEqual(cols('counters'), ['ts', 'compressorStarts']);
  });

  it('only adds columns, never removes them', () => {
    store();
    assert.deepEqual(syncColumns(db, 'process', ['flowTemp', 'outdoorTemp']), ['outdoorTemp']);
    assert.deepEqual(rows('PRAGMA table_info(process)').map((c) => c['name']), ['ts', 'flowTemp', 'returnTemp', 'outdoorTemp']);
  });

  it('refuses unsafe column names', () => {
    assert.throws(() => syncColumns(db, 'process', ['x"; DROP TABLE events; --']));
  });

  it('buffers rounds and writes them in one batch at flush, one row per round', () => {
    const s = store();
    s.addRound(round('process', { flowTemp: 25, returnTemp: 21 }));
    clocks.advance(60);
    s.addRound(round('process', { flowTemp: 25.5, returnTemp: null }));
    s.addRound(round('counter', { compressorStarts: 7555 }));
    assert.equal(rows('SELECT * FROM process').length, 0);

    assert.deepEqual(s.flush(), { rows: 3, events: 0, pending: 0 });
    assert.deepEqual(rows('SELECT ts, flowTemp, returnTemp FROM process ORDER BY ts').map((r) => ({ ...r })), [
      { ts: NOW, flowTemp: 25, returnTemp: 21 },
      { ts: NOW + 60, flowTemp: 25.5, returnTemp: null },
    ]);
    assert.equal(rows('SELECT * FROM counters').length, 1);
  });

  it('keeps readings in memory while the clock is not synchronised and timestamps them correctly afterwards', () => {
    clocks.synced = false;
    clocks.wallMs = 0; // wrong time after a power cut
    const s = store();
    s.addRound(round('process', { flowTemp: 24, returnTemp: 20 }));
    assert.deepEqual(s.flush(), { rows: 0, events: 0, pending: 1 });

    clocks.advance(300);
    clocks.wallMs = (NOW + 300) * 1000; // NTP synchronised
    clocks.synced = true;
    assert.equal(s.flush().rows, 1);
    assert.deepEqual(rows('SELECT ts FROM process').map((r) => r['ts']), [NOW]);
  });

  it('drops readings older than the in-memory limit and records it', () => {
    clocks.synced = false;
    const s = store(600);
    s.addRound(round('process', { flowTemp: 24, returnTemp: 20 }));
    clocks.advance(601);
    s.addRound(round('process', { flowTemp: 24, returnTemp: 20 }));
    clocks.synced = true;
    clocks.wallMs = NOW * 1000;
    assert.equal(s.flush().rows, 1);
    const dropped = rows(`SELECT data FROM events WHERE kind = 'samples_dropped'`);
    assert.deepEqual(JSON.parse(String(dropped[0]?.['data'])), { count: 1, reason: 'clock not synchronised' });
  });

  describe('parameters', () => {
    const settingEvents = () =>
      rows(`SELECT kind, ts, data FROM events WHERE kind LIKE 'setting_%' ORDER BY id`).map((r) => ({
        kind: r['kind'],
        ts: r['ts'],
        data: JSON.parse(String(r['data'])),
      }));

    it('records the first value as a baseline and each change immediately, with before and after', () => {
      const s = store();
      s.addRound(round('parameter', { heatCurve: 0.2 }));
      clocks.advance(60);
      s.addRound(round('parameter', { heatCurve: 0.2 }));
      clocks.advance(60);
      const produced = s.addRound(round('parameter', { heatCurve: 0.25 }));

      assert.equal(produced.length, 1);
      // Written without waiting for the periodic flush.
      assert.deepEqual(settingEvents(), [
        { kind: 'setting_baseline', ts: NOW, data: { key: 'heatCurve', value: 0.2 } },
        { kind: 'setting_change', ts: NOW + 120, data: { key: 'heatCurve', from: 0.2, to: 0.25 } },
      ]);
    });

    it('does not treat an unreadable parameter as a change', () => {
      const s = store();
      s.addRound(round('parameter', { heatCurve: 0.2 }));
      s.addRound(round('parameter', { heatCurve: null }));
      s.addRound(round('parameter', { heatCurve: 0.2 }));
      assert.equal(settingEvents().length, 1);
    });

    it('remembers the last values across restarts: no new baseline, a change made while stopped is caught', () => {
      store().addRound(round('parameter', { heatCurve: 0.2 }));
      clocks.advance(3600);
      const restarted = store();
      assert.equal(restarted.currentParameters().get('heatCurve'), 0.2);
      restarted.addRound(round('parameter', { heatCurve: 0.2 }));
      restarted.addRound(round('parameter', { heatCurve: 0.15 }));
      assert.deepEqual(settingEvents().map((e) => e.kind), ['setting_baseline', 'setting_change']);
    });
  });
});
