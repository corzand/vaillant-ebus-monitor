import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { QUARTER } from '../../src/analytics/ev-charging.ts';
import { chargingRows, ChargingTagger, houseQuarters, requestFullRecognition } from '../../src/solaredge/charging.ts';
import { solarRows } from '../../src/solaredge/sync.ts';
import { openDb, syncColumns, type Db } from '../../src/store/db.ts';

const DAY = Date.parse('2026-12-01T00:00:00+01:00') / 1000;
const cars = [
  { name: 'A', kw: 2.4 },
  { name: 'B', kw: 3.0, maxKwh: 11 },
];

/** House quarters as photovoltaic rows (all from the grid), at 0.3 kW plus the given loads [from h, to h, kW]. */
function addHouse(db: Db, start: number, hours: number, loads: [number, number, number][]): void {
  const insert = db.prepare('INSERT OR REPLACE INTO solar (ts, pv_wh, import_wh, export_wh, charge_wh, discharge_wh) VALUES (?, 0, ?, 0, 0, 0)');
  for (let i = 0; i < hours * 4; i++) {
    const h = i / 4;
    const kw = 0.3 + loads.filter(([a, b]) => h >= a && h < b).reduce((s, [, , x]) => s + x, 0);
    insert.run(start + i * QUARTER, (kw * 1000) / 4);
  }
}

describe('car charging table', () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(':memory:');
  });

  it('takes away the heat pump read on the bus and the water heater read from its plug', () => {
    addHouse(db, DAY, 24, [[1, 4, 2.6], [10, 12, 2.4]]);
    syncColumns(db, 'process', ['electricPower']);
    const minute = db.prepare('INSERT INTO process (ts, "electricPower") VALUES (?, 2.6)');
    for (let t = DAY + 3600; t < DAY + 4 * 3600; t += 60) minute.run(t);
    const plug = db.prepare("INSERT INTO plug (device, ts, power_w) VALUES ('dhw', ?, 2400)");
    for (let t = DAY + 10 * 3600; t < DAY + 12 * 3600; t += 60) plug.run(t);
    const q = houseQuarters(db, DAY, DAY + 86400);
    assert.equal(q.length, 96);
    assert.ok(q.every((x) => Math.abs(x.kw - 0.3) < 1e-9), 'only the background is left');
    assert.equal(new ChargingTagger(db, { cars }).update()!.sessions, 0);
  });

  it('takes away the electric radiator, so that it is never taken for a car', () => {
    addHouse(db, DAY, 24, [[10, 14, 2.4]]);
    assert.equal(new ChargingTagger(db, { cars }).update()!.sessions, 1, 'a flat step at a car\'s power');
    const shelly = db.prepare("INSERT INTO plug (device, ts, power_w) VALUES ('radiator', ?, 2400)");
    for (let t = DAY + 10 * 3600; t < DAY + 14 * 3600; t += 60) shelly.run(t);
    assert.ok(houseQuarters(db, DAY, DAY + 86400).every((x) => Math.abs(x.kw - 0.3) < 1e-9));
    assert.equal(new ChargingTagger(db, { cars }).update()!.sessions, 0);
  });

  it('falls back on the hourly heat-pump average once the minutes are gone', () => {
    addHouse(db, DAY, 24, [[1, 4, 2.6]]);
    const hourly = db.prepare("INSERT INTO hourly (metric, hour, avg, min, max, count) VALUES ('electricPower', ?, 2.6, 2.6, 2.6, 60)");
    for (let h = 1; h < 4; h++) hourly.run(DAY + h * 3600);
    assert.ok(houseQuarters(db, DAY, DAY + 86400).every((x) => Math.abs(x.kw - 0.3) < 1e-9));
  });

  it('stores the sessions per quarter and shows them in the photovoltaic rows', () => {
    addHouse(db, DAY, 24, [[19, 21, 3.0]]);
    const result = new ChargingTagger(db, { cars }).update();
    assert.deepEqual({ full: result!.full, sessions: result!.sessions, written: result!.written }, { full: true, sessions: 1, written: 8 });
    const rows = chargingRows(db, DAY, DAY + 86400);
    assert.equal(rows.size, 8);
    const first = rows.get(DAY + 19 * 3600)!;
    assert.deepEqual(first, { ts: DAY + 19 * 3600, session: DAY + 19 * 3600, car: 'B', certainty: 'likely', wh: 750 });
    const solar = solarRows(db, DAY + 19 * 3600, DAY + 19 * 3600 + QUARTER);
    assert.deepEqual(solar[0]!.ev, { car: 'B', certainty: 'likely', session: DAY + 19 * 3600, wh: 750 });
    assert.equal(solarRows(db, DAY, DAY + QUARTER)[0]!.ev, null);
  });

  it('rewrites only what changed, and only the last days', () => {
    addHouse(db, DAY, 24, [[19, 21, 3.0]]);
    const tagger = new ChargingTagger(db, { cars });
    tagger.update();
    const again = tagger.update()!;
    assert.equal(again.full, false);
    assert.equal(again.written + again.deleted, 0);
    // A charge in progress at the last update grows at the next one.
    addHouse(db, DAY + 86400, 22, [[20, 21, 2.4]]);
    const growing = tagger.update()!;
    assert.equal(growing.written, 4);
    addHouse(db, DAY + 86400, 24, [[20, 23, 2.4]]);
    const grown = tagger.update()!;
    assert.equal(grown.full, false);
    assert.equal(grown.written, 8, 'only the new quarters');
    assert.equal(chargingRows(db, DAY + 86400, DAY + 2 * 86400).size, 12);
  });

  it('removes a session that no longer holds', () => {
    addHouse(db, DAY, 24, [[19, 21, 3.0]]);
    const tagger = new ChargingTagger(db, { cars });
    tagger.update();
    addHouse(db, DAY, 24, []); // corrected quarters: nothing there
    assert.equal(tagger.update()!.deleted, 8);
    assert.equal(chargingRows(db, DAY, DAY + 86400).size, 0);
  });

  it('recognises the whole history again when the settings change, older quarters arrive or a backfill asks', () => {
    addHouse(db, DAY, 24, [[19, 21, 3.0]]);
    new ChargingTagger(db, { cars }).update();
    assert.equal(new ChargingTagger(db, { cars }).update()!.full, false);
    assert.equal(new ChargingTagger(db, { cars: [{ name: 'A', kw: 2.4 }] }).update()!.full, true);
    assert.equal(chargingRows(db, DAY, DAY + 86400).get(DAY + 19 * 3600)!.car, 'A');
    const tagger = new ChargingTagger(db, { cars: [{ name: 'A', kw: 2.4 }] });
    addHouse(db, DAY - 10 * 86400, 24, []);
    assert.equal(tagger.update()!.full, true, 'older quarters');
    assert.equal(tagger.update()!.full, false);
    requestFullRecognition(db);
    assert.equal(tagger.update()!.full, true);
  });

  it('does nothing without photovoltaic quarters', () => {
    assert.equal(new ChargingTagger(db, { cars }).update(), null);
  });
});
