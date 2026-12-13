import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { billSections, euro, monthName, type CostItems } from '../../web/src/cost.ts';


describe('dashboard: electricity cost', () => {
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
