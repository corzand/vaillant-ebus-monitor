import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ChargingTagger, houseQuarters } from '../../src/solaredge/charging.ts';
import { correctGridWh } from '../../src/solaredge/grid.ts';
import { solarRows, storeQuarters } from '../../src/solaredge/sync.ts';
import { openDb } from '../../src/store/db.ts';

const T = Date.parse('2026-12-01T20:00:00+01:00') / 1000;
const correction = { scale: 0.7, offsetWh: 6 };
const near = (a: number | null | undefined, b: number) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

describe('grid meter correction', () => {
  it('takes away the offset, divides by the scale, never goes below zero', () => {
    near(correctGridWh(706, T, correction), 1000);
    assert.equal(correctGridWh(4, T, correction), 0);
    assert.equal(correctGridWh(null, T, correction), null);
    assert.equal(correctGridWh(706, T, undefined), 706);
  });

  it('stops at the day the meter was fixed', () => {
    const until = T + 900;
    near(correctGridWh(706, T, { ...correction, until }), 1000);
    assert.equal(correctGridWh(706, until, { ...correction, until }), 706);
  });

  it('corrects import and export in the photovoltaic rows, and the house consumption with them', () => {
    const db = openDb(':memory:');
    storeQuarters(db, [{ ts: T, pvWh: 200, importWh: 706, exportWh: 76, chargeWh: 50, dischargeWh: 30, batteryWh: 1000, batterySoe: 0.5 }]);
    const [raw] = solarRows(db, T, T + 900);
    assert.equal(raw!.loadWh, 200 + 706 + 30 - 76 - 50);
    const [row] = solarRows(db, T, T + 900, correction);
    near(row!.importWh, 1000);
    near(row!.exportWh, 100);
    near(row!.loadWh, 200 + 1000 + 30 - 100 - 50);
    assert.equal(row!.pvWh, 200, 'production and batteries come from the inverter: untouched');
  });

  it('corrects the house the charging recognition works on, and recognises everything again when it changes', () => {
    const db = openDb(':memory:');
    storeQuarters(db, [{ ts: T, pvWh: 0, importWh: 706, exportWh: 0, chargeWh: 0, dischargeWh: 0, batteryWh: null, batterySoe: null }]);
    near(houseQuarters(db, T, T + 900, correction)[0]!.kw, 4);
    near(houseQuarters(db, T, T + 900)[0]!.kw, 2.824);
    const cars = [{ name: 'A', kw: 3.7 }];
    assert.equal(new ChargingTagger(db, { cars }).update()!.full, true);
    assert.equal(new ChargingTagger(db, { cars }).update()!.full, false);
    assert.equal(new ChargingTagger(db, { cars }, correction).update()!.full, true);
  });
});
