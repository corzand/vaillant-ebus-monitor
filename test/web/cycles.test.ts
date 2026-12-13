import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '../../src/store/db.ts';
import { insertEvent } from '../../src/store/queries.ts';
import { CYCLE_LIST_MAX, cyclesAnswer } from '../../src/web/cycles.ts';

const T0 = 1_797_000_000 - (1_797_000_000 % 3600);

describe('cycles list', () => {
  let dir: string;
  let db: Db;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-cycles-'));
    db = openDb(join(dir, 'c.db'));
    db.exec('ALTER TABLE process ADD COLUMN "electricPower" REAL; ALTER TABLE process ADD COLUMN "flowTemp" REAL; ALTER TABLE process ADD COLUMN "outdoorTemp" REAL');
    const insert = db.prepare('INSERT INTO process (ts, electricPower, flowTemp, outdoorTemp) VALUES (?, ?, ?, ?)');
    // A 2-hour cycle at 0.6 kW from T0, flow 30 °C, outdoor 4 °C; off for an hour; a 10-minute cycle at 1.2 kW.
    for (let ts = T0; ts < T0 + 2 * 3600; ts += 60) insert.run(ts, 0.6, 30, 4);
    for (let ts = T0 + 2 * 3600; ts < T0 + 3 * 3600; ts += 60) insert.run(ts, 0, 25, 3);
    for (let ts = T0 + 3 * 3600; ts < T0 + 3 * 3600 + 600; ts += 60) insert.run(ts, 1.2, 32, 2);
    insertEvent(db, 'cycle', T0, { durationSec: 7200, steadyKw: 0.6, lowRegime: false, offBeforeSec: null }, T0 + 7200);
    insertEvent(db, 'cycle', T0 + 3 * 3600, { durationSec: 600, steadyKw: null, lowRegime: null, offBeforeSec: 3600 }, T0 + 3 * 3600 + 600);
    insertEvent(db, 'anomaly', T0 + 3 * 3600, { kind: 'short_cycle' }, T0 + 3 * 3600 + 600);
  });

  after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists the cycles of the span, newest first, with energy and mean temperatures', () => {
    const a = cyclesAnswer(db, T0 - 3600, T0 + 6 * 3600);
    assert.equal(a.total, 2);
    assert.equal(a.shortSec, 15 * 60);
    const [short, long] = a.cycles;
    assert.equal(short!.start, T0 + 3 * 3600);
    assert.equal(short!.durationSec, 600);
    assert.ok(Math.abs(short!.kwh! - 0.2) < 1e-9, `10 min at 1.2 kW: ${short!.kwh}`);
    assert.equal(short!.meanFlow, 32);
    assert.equal(short!.offBeforeSec, 3600);
    assert.ok(Math.abs(long!.kwh! - 1.2) < 1e-9, `2 h at 0.6 kW: ${long!.kwh}`);
    assert.equal(long!.meanOutdoor, 4);
    assert.equal(long!.steadyKw, 0.6);
    assert.equal(long!.lowRegime, false);
  });

  it('keeps only the cycles that start in the span', () => {
    assert.deepEqual(cyclesAnswer(db, T0 + 3600, T0 + 6 * 3600).cycles.map((c) => c.start), [T0 + 3 * 3600]);
    assert.deepEqual(cyclesAnswer(db, T0 + 6 * 3600, T0 + 7 * 3600), { total: 0, shortSec: 900, cycles: [] });
  });

  it('lists the newest ones only, but counts them all', () => {
    for (let i = 0; i < CYCLE_LIST_MAX + 5; i++) insertEvent(db, 'cycle', T0 + 10 * 3600 + i * 1200, { durationSec: 600 }, T0 + 10 * 3600 + i * 1200 + 600);
    const a = cyclesAnswer(db, T0 + 10 * 3600, T0 + 100 * 3600);
    assert.equal(a.total, CYCLE_LIST_MAX + 5);
    assert.equal(a.cycles.length, CYCLE_LIST_MAX);
    assert.equal(a.cycles[0]!.start, T0 + 10 * 3600 + (CYCLE_LIST_MAX + 4) * 1200);
    assert.equal(a.cycles[0]!.kwh, null, 'no readings');
  });
});
