import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asPower, averageKw, axisLabel, barSpan, crumbs, energyView, finer, gridShare, niceMax, niceTicks, partsOf } from '../../web/src/energy-view.ts';

// Local times, whatever the time zone of the machine running the tests.
const local = (y: number, m: number, d: number, h = 0) => Math.floor(new Date(y, m - 1, d, h).getTime() / 1000);
const SEASON = local(2026, 10, 1);

describe('dashboard: Energia e spesa', () => {
  it('stacks heat pumps, cars and the rest, each with where to look closer', () => {
    const parts = partsOf(['A', 'B'], true, true);
    assert.deepEqual(parts.map((p) => p.id), ['heating', 'hotWater', 'radiator', 'car:A', 'car:B', 'rest']);
    assert.deepEqual(parts.map((p) => p.href), ['#/riscaldamento', '#/acqua-calda', '#/riscaldamento', '#/energia/ricariche?auto=A', '#/energia/ricariche?auto=B', null]);
    const values = { heating: 1, hotWater: 2, radiator: 5, cars: { A: 3 }, rest: 4 };
    assert.deepEqual(parts.map((p) => p.value(values)), [1, 2, 5, 3, 0, 4]);
    assert.deepEqual(partsOf([], false, false).map((p) => p.id), ['heating', 'rest'], 'no water heater, no radiator, no cars');
  });

  it('gives the grid share of a part, never above 1 and none without energy', () => {
    assert.equal(gridShare(1, 4), 0.25);
    assert.equal(gridShare(1.2, 1), 1, 'the grid also charged the batteries');
    assert.equal(gridShare(0, 2), 0);
    assert.equal(gridShare(0, 0), null);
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
    // Round ticks for each top niceMax gives.
    assert.deepEqual(niceTicks(5), { ticks: [0, 1, 2, 3, 4, 5], digits: 0 });
    assert.deepEqual(niceTicks(2), { ticks: [0, 0.5, 1, 1.5, 2], digits: 1 });
    assert.deepEqual(niceTicks(20), { ticks: [0, 5, 10, 15, 20], digits: 0 });
    assert.deepEqual(niceTicks(100), { ticks: [0, 20, 40, 60, 80, 100], digits: 0 });
    assert.equal(niceTicks(1).ticks.length, 6);
    assert.equal(niceTicks(0.2).digits, 2);
  });
});

describe('energy bars: power or energy', () => {
  it('draws quarters and hours as average kW, days and months as kWh', () => {
    assert.equal(asPower('quarter'), true);
    assert.equal(asPower('hour'), true);
    assert.equal(asPower('day'), false);
    assert.equal(averageKw(0.9, 1), 3.6, 'a quarter at 3.6 kW');
    assert.equal(averageKw(3, 4), 3, 'a full hour');
    assert.equal(averageKw(1, 2), 2, 'half an hour of data');
    assert.equal(averageKw(1, 0), 0);
    assert.equal(axisLabel('quarter', false), "kWh all'ora (kW), media di ogni quarto d'ora");
    assert.equal(axisLabel('hour', false), "kWh all'ora (kW)");
    assert.equal(axisLabel('day', false), 'kWh per giorno');
    assert.equal(axisLabel('hour', true), '€ per ora');
  });
});
