import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { autoBucket, bucketStart, chargingSessions, houseBars, houseTotals, quarterAveragesOf, quarterCost, quarterGrid, quarterParts, type HouseQuarter } from '../../src/analytics/house.ts';

const Q = 1_796_828_400; // a quarter start (and an hour start)
const close = (actual: number | null | undefined, expected: number) => assert.ok(actual !== null && actual !== undefined && Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);
const at = (iso: string) => Date.parse(iso) / 1000;

const q = (ts: number, r: Partial<HouseQuarter> = {}): HouseQuarter => ({
  ts,
  loadWh: 0,
  pvWh: 0,
  importWh: 0,
  exportWh: 0,
  chargeWh: 0,
  dischargeWh: 0,
  batterySoe: null,
  heatingKw: null,
  hotWaterKw: null,
  radiatorKw: null,
  ev: null,
  costEur: null,
  ...r,
});
const ev = (car: string, session: number, certainty: string, wh = 600) => ({ car, certainty, session, wh });

describe('house parts, quarter by quarter', () => {
  it('splits the house into heating, hot water, cars and the rest, never below zero', () => {
    const parts = quarterParts(q(Q, { loadWh: 1500, heatingKw: 2, hotWaterKw: 0.4, ev: ev('A', Q, 'sure', 600) }))!;
    close(parts.heating, 0.5);
    close(parts.hotWater, 0.1);
    close(parts.cars['A'], 0.6);
    close(parts.rest, 0.3);
    assert.equal(quarterParts(q(Q, { loadWh: 100, heatingKw: 2 }))!.rest, 0);
    assert.equal(quarterParts(q(Q, { loadWh: null })), null, 'no complete balance');
    close(quarterParts(q(Q, { loadWh: 500 }))!.rest, 0.5);
  });

  it('shares a quarter\'s cost in proportion to the energy, scaling the parts down to the house', () => {
    const c = quarterCost(q(Q, { loadWh: 2000, heatingKw: 2, hotWaterKw: 1, ev: ev('A', Q, 'sure', 1000), costEur: 0.4 }))!;
    close(c.heating, 0.1);
    close(c.hotWater, 0.05);
    close(c.cars['A'], 0.2);
    close(c.rest, 0.05);
    const over = quarterCost(q(Q, { loadWh: 1000, heatingKw: 6, hotWaterKw: 2, costEur: 0.2 }))!;
    close(over.heating, 0.15);
    close(over.hotWater, 0.05);
    close(over.rest, 0);
    assert.deepEqual(quarterCost(q(Q, { loadWh: null, costEur: 0.1 })), { heating: 0, hotWater: 0, radiator: 0, cars: {}, rest: 0.1 });
    assert.equal(quarterCost(q(Q, { loadWh: 500 })), null, 'no tariff');
  });

  it('takes the electric radiator out of the rest, with its share of the cost', () => {
    const quarter = q(Q, { loadWh: 500, importWh: 250, radiatorKw: 0.5, heatingKw: 0.4, costEur: 0.1 });
    const parts = quarterParts(quarter)!;
    close(parts.radiator, 0.125);
    close(parts.rest, 0.275);
    close(quarterCost(quarter)!.radiator, 0.025);
    close(quarterGrid(quarter)!.radiator, 0.0625);
    const [bar] = houseBars([quarter], 'hour', []);
    close(bar!.kwh.radiator, 0.125);
    close(bar!.eur!.radiator, 0.025);
  });

  it('shares the grid energy like its cost', () => {
    const g = quarterGrid(q(Q, { loadWh: 2000, importWh: 1000, heatingKw: 2, hotWaterKw: 1, ev: ev('A', Q, 'sure', 1000) }))!;
    close(g.heating, 0.25);
    close(g.hotWater, 0.125);
    close(g.cars['A'], 0.5);
    close(g.rest, 0.125);
    assert.equal(quarterGrid(q(Q, { loadWh: 500, importWh: null })), null, 'no grid data');
  });
});

describe('house bars', () => {
  it('widens the bars with the span', () => {
    assert.equal(autoBucket(86_400), 'quarter');
    assert.equal(autoBucket(7 * 86_400), 'hour');
    assert.equal(autoBucket(30 * 86_400), 'day');
    assert.equal(autoBucket(365 * 86_400), 'month');
  });

  it('starts days and months at local midnight, across the clock changes', () => {
    assert.equal(bucketStart(at('2026-03-29T10:00:00+02:00'), 'day'), at('2026-03-29T00:00:00+01:00'));
    assert.equal(bucketStart(at('2026-10-25T23:45:00+01:00'), 'day'), at('2026-10-25T00:00:00+02:00'));
    assert.equal(bucketStart(at('2026-04-15T10:00:00+02:00'), 'month'), at('2026-04-01T00:00:00+02:00'));
    assert.equal(bucketStart(Q + 1800, 'hour'), Q);
    assert.equal(bucketStart(Q + 1000, 'quarter'), Q + 900);
  });

  it('sums the quarters of each bar, the complete ones for the energies', () => {
    const quarters = [
      q(Q, { loadWh: 250, pvWh: 100, importWh: 150, heatingKw: 0.4, batterySoe: 0.2, costEur: 0.03 }),
      q(Q + 900, { loadWh: 250, pvWh: 100, importWh: 150, heatingKw: 0.4, batterySoe: 0.4, costEur: 0.03 }),
      q(Q + 1800, { loadWh: null, pvWh: null, importWh: 400, batterySoe: 0.3, costEur: 0.08 }),
      q(Q + 3600, { loadWh: 1000, ev: ev('B', Q + 3600, 'sure', 900) }),
    ];
    const [first, second] = houseBars(quarters, 'hour', ['A', 'B']);
    assert.equal(first!.ts, Q);
    assert.equal(first!.quarters, 2);
    close(first!.houseKwh, 0.5);
    close(first!.pvKwh, 0.2);
    close(first!.importKwh, 0.3);
    close(first!.kwh.heating, 0.2);
    close(first!.kwh.rest, 0.3);
    assert.deepEqual(first!.kwh.cars, { A: 0, B: 0 });
    close(first!.soe, 0.3);
    close(first!.eur!.rest, 0.03 * 0.6 + 0.03 * 0.6 + 0.08);
    close(second!.kwh.cars['B'], 0.9);
    close(second!.kwh.rest, 0.1);
    assert.equal(second!.eur, null, 'no cost in that hour');
  });
});

describe('house totals', () => {
  it('totals only the quarters with a complete balance, and the parts where they were read', () => {
    const t = houseTotals(
      [
        q(Q, { pvWh: 100, importWh: 50, exportWh: 20, chargeWh: 30, loadWh: 100, batterySoe: 0.3, heatingKw: 0.2, hotWaterKw: 0.8 }),
        q(Q + 900, { pvWh: null, importWh: 400, loadWh: null, batterySoe: 0.25, heatingKw: 1, hotWaterKw: 1 }),
        q(Q + 1800, { dischargeWh: 200, loadWh: 200 }),
      ],
      [],
      Q,
    );
    assert.equal(t.complete, 2);
    close(t.houseKwh, 0.3);
    close(t.importKwh, 0.05);
    close(t.dischargeKwh, 0.2);
    assert.equal(t.lastSoe, 0.25);
    close(t.heatPump?.kwh, 0.05);
    close(t.heatPump?.houseKwh, 0.1);
    close(t.waterHeater?.kwh, 0.2);
    assert.equal(t.waterHeater?.quarters, 1);
    assert.equal(t.eur, null);
  });

  it('totals each car: energy, sessions started in the span, energy with an uncertain car', () => {
    const t = houseTotals(
      [
        q(Q, { loadWh: 700, ev: ev('A', Q - 900, 'likely') }),
        q(Q + 900, { loadWh: 700, ev: ev('A', Q + 900, 'uncertain') }),
        q(Q + 1800, { loadWh: 700, ev: ev('A', Q + 900, 'uncertain') }),
        q(Q + 2700, { loadWh: 900, ev: ev('B', Q + 2700, 'sure') }),
        q(Q + 3600, { loadWh: 100 }),
      ],
      ['A', 'B'],
      Q,
    );
    close(t.cars['A']!.kwh, 1.8);
    assert.equal(t.cars['A']!.sessions, 1, 'the session started before the span is not counted');
    close(t.cars['A']!.uncertainKwh, 1.2);
    assert.deepEqual(t.cars['B'], { kwh: 0.6, sessions: 1, uncertainKwh: 0 });
  });

  it('gives parts with the same energy a different grid share, by when they ran', () => {
    // Heating at night from the grid, hot water at noon from the sun: 0.5 kWh each.
    const t = houseTotals(
      [
        q(Q, { loadWh: 1000, importWh: 1000, heatingKw: 2, costEur: 0.2 }),
        q(Q + 900, { loadWh: 1000, pvWh: 1000, hotWaterKw: 2, costEur: 0 }),
        q(Q + 1800, { loadWh: null, importWh: 400, costEur: 0.08 }),
      ],
      ['A'],
      Q,
    );
    close(t.heatPump?.kwh, 0.5);
    close(t.waterHeater?.kwh, 0.5);
    close(t.grid.heating, 0.5);
    close(t.grid.hotWater, 0);
    close(t.grid.rest, 0.5);
    close(t.grid.cars['A'], 0);
    close(t.grid.heating + t.grid.hotWater + t.grid.rest, t.importKwh);
    close(t.eur!.heating, 0.1);
    close(t.eur!.hotWater, 0);
  });

  it('adds up the cost of each part', () => {
    const t = houseTotals([q(Q, { loadWh: 2000, heatingKw: 2, costEur: 0.4 }), q(Q + 900, { loadWh: null, costEur: 0.1 })], [], Q);
    close(t.eur!.heating, 0.1);
    close(t.eur!.rest, 0.4);
  });
});

describe('power on the quarters', () => {
  it('averages minute readings, with at least 8 in the quarter', () => {
    const ts = Array.from({ length: 15 }, (_, i) => Q + i * 60).concat([Q + 900, Q + 960]);
    const values = ts.map((_, i) => (i < 15 ? (i < 5 ? 1 : 0.4) : 2));
    const [first, second] = quarterAveragesOf({ ts, values, resolution: 'raw' }, [Q, Q + 900]);
    close(first, (5 * 1 + 10 * 0.4) / 15);
    assert.equal(second, null);
  });

  it('fills the quarters of an hour with its average', () => {
    assert.deepEqual(quarterAveragesOf({ ts: [Q], values: [0.6], resolution: 'hour' }, [Q, Q + 900, Q + 2700, Q + 3600]), [0.6, 0.6, 0.6, null]);
  });
});

describe('charging sessions', () => {
  it('groups the quarters of each session, with its energy and cost, most recent first', () => {
    const sessions = chargingSessions([
      q(Q, { loadWh: 1000, ev: ev('A', Q, 'likely', 900), costEur: 0.2 }),
      q(Q + 900, { loadWh: 1000, ev: ev('A', Q, 'uncertain', 900), costEur: 0.2 }),
      q(Q + 3600, { loadWh: 900, ev: ev('B', Q + 3600, 'sure', 900) }),
    ]);
    assert.equal(sessions.length, 2);
    assert.deepEqual({ ...sessions[0]!, kwh: Math.round(sessions[0]!.kwh * 1000) }, { car: 'B', certainty: 'sure', start: Q + 3600, end: Q + 4500, kwh: 900, eur: null });
    assert.equal(sessions[1]!.certainty, 'uncertain', 'uncertain if any quarter is');
    assert.equal(sessions[1]!.end, Q + 1800);
    close(sessions[1]!.kwh, 1.8);
    close(sessions[1]!.eur, 0.36);
  });
});
