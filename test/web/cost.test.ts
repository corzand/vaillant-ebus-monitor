import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { billSections, euro, monthName, splitCost, type CostItems } from '../../web/src/cost.ts';

const close = (actual: number | undefined, expected: number) => assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-12, `${actual} ≠ ${expected}`);
const ev = (car: string, wh: number) => ({ car, certainty: 'sure', session: 0, wh });

describe('dashboard: electricity cost', () => {
  it("splits each quarter's cost in proportion to the energy of the parts of the house", () => {
    const rows = [
      // 2 kWh house: 0.5 heating, 0.25 hot water, 1 car, 0.25 rest.
      { loadWh: 2000, ev: ev('A', 1000), costEur: 0.4 },
      // Parts above the house (meters read at different times): scaled down to it, nothing left for the rest.
      { loadWh: 1000, ev: null, costEur: 0.2 },
      // No house consumption known: all to the rest. No cost: nothing.
      { loadWh: null, ev: null, costEur: 0.1 },
      { loadWh: 500, ev: ev('B', 500), costEur: null },
    ];
    const split = splitCost(rows, [2, 6, 1, 1], [1, 2, null, 0], ['A', 'B']);
    close(split.heating, 0.1 + 0.2 * (1.5 / 2));
    close(split.hotWater, 0.05 + 0.2 * (0.5 / 2));
    close(split.cars['A'], 0.2);
    assert.equal(split.cars['B'], 0);
    close(split.rest, 0.05 + 0 + 0.1);
    close(split.heating + split.hotWater + split.cars['A']! + split.rest, 0.7);
  });

  it('groups the items as the bill does', () => {
    const items: CostItems = { energy: 10, dispatch: 2, supplyFixed: 6, network: 3, networkFixed: 2, networkPower: 12, system: 5, systemFixed: 0, excise: 4, vat: 4.4 };
    assert.deepEqual(
      billSections(items).map((s) => s.eur),
      [18, 17, 5, 4, 4.4],
    );
  });

  it('names the month of the regulated charges', () => {
    assert.equal(monthName('2026-11'), 'novembre 2026');
    assert.equal(monthName('2027-01'), 'gennaio 2027');
  });

  it('writes euro the Italian way, cents of a cent for small amounts', () => {
    assert.equal(euro(12.345), '12,35 €');
    assert.equal(euro(0.0425), '0,043 €');
    assert.equal(euro(12345.6, 0), '12.346 €');
  });
});
