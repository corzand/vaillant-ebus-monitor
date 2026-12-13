// Local dates of the dashboard are the home's: the browser runs in Italy.
process.env.TZ = 'Europe/Rome';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { alignBars, barSlot, change, compareFromQuery, compareSpan, comparison, comparisonDegrees, comparisonPoints, cutToData, outdoorWarning, yearBefore } from '../../web/src/compare.ts';

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime() / 1000;
const kwh = (v: number) => `${v.toLocaleString('it-IT', { maximumFractionDigits: 1 })} kWh`;

describe('comparisons: which period', () => {
  it('reads the comparison from the address', () => {
    assert.equal(compareFromQuery('?range=7&cmp=prev'), 'prev');
    assert.equal(compareFromQuery('?cmp=year'), 'year');
    assert.equal(compareFromQuery('?cmp=other'), 'none');
    assert.equal(compareFromQuery(''), 'none');
  });

  it('takes the period just before, as long', () => {
    assert.deepEqual(compareSpan({ from: 1000, to: 1600 }, 'prev'), { from: 400, to: 1000 });
    assert.equal(compareSpan({ from: 1000, to: 1600 }, 'none'), null);
  });

  it('takes the same local dates a year earlier, 29 February on the 28th', () => {
    assert.deepEqual(compareSpan({ from: local(2026, 12, 1), to: local(2026, 12, 8, 14, 30) }, 'year'), { from: local(2025, 12, 1), to: local(2025, 12, 8, 14, 30) });
    assert.equal(yearBefore(local(2028, 2, 29, 10)), local(2027, 2, 28, 10));
    // Across the clock change: still midnight local time.
    assert.equal(yearBefore(local(2026, 3, 30)), local(2025, 3, 30));
  });

  it('cuts the other period to the data of this one', () => {
    const span = { from: 10_000, to: 20_000 };
    assert.deepEqual(cutToData({ from: 0, to: 10_000 }, span, 18_000), { from: 0, to: 8000 });
    assert.deepEqual(cutToData({ from: 0, to: 10_000 }, span, null), { from: 0, to: 10_000 });
    assert.deepEqual(cutToData({ from: 0, to: 10_000 }, span, 25_000), { from: 0, to: 10_000 });
  });
});

describe('comparisons: a figure against the other period', () => {
  it('says what it was and the change, coloured by which way is better', () => {
    assert.deepEqual(comparison(125, 140, 'lower', kwh), { text: 'era 140 kWh · −11%', tone: 'better' });
    assert.deepEqual(comparison(150, 140, 'lower', kwh), { text: 'era 140 kWh · +7%', tone: 'worse' });
    assert.deepEqual(comparison(4.2, 3.9, 'higher', (v) => String(v)), { text: 'era 3.9 · +8%', tone: 'better' });
    assert.deepEqual(comparison(140.5, 140, 'lower', kwh), { text: 'era 140 kWh · ±0%', tone: 'same' });
    assert.equal(comparison(12, 10, 'none', kwh).tone, 'none');
  });

  it('never compares with a zero that is missing data', () => {
    assert.deepEqual(comparison(125, null, 'lower', kwh), { text: 'nessun dato per il confronto', tone: 'none' });
    assert.deepEqual(comparison(2, 0, 'lower', kwh), { text: 'era 0 kWh', tone: 'none' });
    assert.deepEqual(comparison(null, 5, 'lower', kwh), { text: 'era 5 kWh', tone: 'none' });
  });

  it('compares shares in percentage points, and gives the bare change for tables', () => {
    assert.deepEqual(comparisonPoints(0.42, 0.35, 'higher'), { text: 'era 35% · +7 punti', tone: 'better' });
    assert.deepEqual(comparisonPoints(0.344, 0.35, 'higher'), { text: 'era 35% · −1 punto', tone: 'worse' });
    assert.equal(comparisonPoints(0.42, null, 'higher').text, 'nessun dato per il confronto');
    assert.equal(change(125, 140), '−11%');
    assert.equal(change(5, 0), null);
    assert.equal(change(5, null), null);
  });

  it('compares temperatures in degrees', () => {
    assert.deepEqual(comparisonDegrees(24.9, 25.2, 'lower'), { text: 'era 25,2 °C · −0,3 °C', tone: 'better' });
    assert.deepEqual(comparisonDegrees(7.6, 5.1, 'none'), { text: 'era 5,1 °C · +2,5 °C', tone: 'none' });
    assert.equal(comparisonDegrees(25, 25.04, 'lower').tone, 'same');
  });

  it('warns when the outdoor temperatures are more than 2 °C apart', () => {
    assert.equal(outdoorWarning(5, 6.5), null);
    assert.match(outdoorWarning(5, 8)!, /era 8,0 °C contro 5,0 °C/);
    assert.equal(outdoorWarning(null, 8), null);
  });
});

describe('comparisons: bars side by side', () => {
  it('puts bars of the two periods at the same position', () => {
    assert.equal(barSlot(local(2026, 12, 3), local(2026, 12, 1, 9), 'day'), 2);
    assert.equal(barSlot(local(2026, 3, 30), local(2026, 3, 28), 'day'), 2, 'a 23-hour day is still a day');
    assert.equal(barSlot(local(2027, 2, 1), local(2026, 10, 1), 'month'), 4);
    assert.equal(barSlot(7200, 1800, 'hour'), 2);
    const bars = [{ ts: local(2026, 12, 1) }, { ts: local(2026, 12, 2) }, { ts: local(2026, 12, 4) }];
    const other = [{ ts: local(2026, 11, 24), value: 5 }, { ts: local(2026, 11, 27), value: 7 }];
    assert.deepEqual(alignBars(bars, local(2026, 12, 1), other, local(2026, 11, 24), 'day'), [5, null, 7]);
  });
});
