import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { barSpan, crumbs, energyView, finer, niceMax, partsOf } from '../../web/src/energy-view.ts';

// Local times, whatever the time zone of the machine running the tests.
const local = (y: number, m: number, d: number, h = 0) => Math.floor(new Date(y, m - 1, d, h).getTime() / 1000);
const SEASON = local(2026, 10, 1);

describe('dashboard: Energia e spesa', () => {
  it('stacks heat pumps, cars and the rest, each with where to look closer', () => {
    const parts = partsOf(['A', 'B'], true);
    assert.deepEqual(parts.map((p) => p.id), ['heating', 'hotWater', 'car:A', 'car:B', 'rest']);
    assert.deepEqual(parts.map((p) => p.href), ['#/riscaldamento', '#/acqua-calda', '#/energia/ricariche?auto=A', '#/energia/ricariche?auto=B', null]);
    const values = { heating: 1, hotWater: 2, cars: { A: 3 }, rest: 4 };
    assert.deepEqual(parts.map((p) => p.value(values)), [1, 2, 3, 0, 4]);
    assert.deepEqual(partsOf([], false).map((p) => p.id), ['heating', 'rest'], 'no water heater, no cars');
  });

  it('opens a bar as a span, months and days in local time', () => {
    assert.deepEqual(barSpan(local(2026, 2, 1), 'month'), { from: local(2026, 2, 1), to: local(2026, 3, 1) });
    assert.deepEqual(barSpan(local(2026, 3, 29), 'day'), { from: local(2026, 3, 29), to: local(2026, 3, 30) });
    assert.deepEqual(barSpan(local(2026, 12, 13, 14), 'hour'), { from: local(2026, 12, 13, 14), to: local(2026, 12, 13, 15) });
    assert.equal(finer.month, 'day');
    assert.equal(finer.quarter, null);
  });

  it('builds the path from the season down to the span', () => {
    const labels = (c: ReturnType<typeof crumbs>) => c.map((x) => x.label);
    assert.deepEqual(labels(crumbs({ from: SEASON, to: local(2026, 12, 13) }, SEASON)), ['Stagione']);
    const month = crumbs({ from: local(2026, 12, 1), to: local(2027, 1, 1) }, SEASON);
    assert.equal(month.length, 2);
    assert.match(month[1]!.label, /dicembre 2026/);
    const day = crumbs({ from: local(2026, 12, 13), to: local(2026, 12, 14) }, SEASON);
    assert.equal(day.length, 3);
    assert.deepEqual(day[1]!.span, { from: local(2026, 12, 1), to: local(2027, 1, 1) });
    assert.match(day[2]!.label, /13 dicembre/);
    const hour = crumbs({ from: local(2026, 12, 13, 14), to: local(2026, 12, 13, 15) }, SEASON);
    assert.equal(hour.length, 4);
    assert.match(hour[3]!.label, /14:00/);
    assert.equal(crumbs({ from: local(2026, 12, 10), to: local(2026, 12, 14) }, SEASON).length, 2, 'a few days: up to their month');
  });

  it('reads the sub-view from the address', () => {
    assert.deepEqual(energyView('#/energia'), { view: 'main', car: null });
    assert.deepEqual(energyView('#/energia/ricariche?auto=A%20B'), { view: 'charging', car: 'A B' });
    assert.deepEqual(energyView('#/energia/offerte'), { view: 'offers', car: null });
  });

  it('rounds the top of the axis', () => {
    assert.equal(niceMax(0), 1);
    assert.equal(niceMax(3.2), 5);
    assert.equal(niceMax(12), 20);
    assert.equal(niceMax(100), 100);
  });
});
