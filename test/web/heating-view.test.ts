import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cycleSpan, heatingDays, periodKwhPerDegreeDay, type DayReport } from '../../web/src/heating-view.ts';

const report = (date: string, kwh: number | null, degreeDays: number | null, powerCut = false): DayReport => ({
  counterDay: { date, kwh, powerCut, meanOutdoor: 5, degreeDays, kwhPerDegreeDay: kwh !== null && degreeDays ? kwh / degreeDays : null, compressorKwh: null },
  cycles: { count: 3, avgSec: 3600, minSec: 900 },
});

describe('Riscaldamento figures', () => {
  it('puts each report on the day its counter refers to, in order, within the period', () => {
    const days = heatingDays(
      [
        { date: '2026-12-12', data: report('2026-12-11', 7, 14) },
        { date: '2026-12-11', data: report('2026-12-10', 6, 13) },
        { date: '2026-12-10', data: report('2026-12-09', 5, 12) },
        { date: '2026-11-16', data: { cycles: { count: 1, avgSec: null, minSec: null } } },
      ],
      '2026-12-10',
      '2026-12-11',
    );
    assert.deepEqual(days.map((d) => d.date), ['2026-12-10', '2026-12-11']);
    assert.equal(days[1]!.kwh, 7);
    assert.deepEqual(heatingDays([{ date: '2026-11-16', data: { cycles: { count: 1, avgSec: null, minSec: null } } }], '2026-11-16', '2026-11-16')[0]!.kwh, null);
  });

  it('keeps one row per day, the report with the counter where an old one shares its day', () => {
    const days = heatingDays(
      [
        { date: '2026-11-15', data: { cycles: { count: 9, avgSec: null, minSec: null } } },
        { date: '2026-11-16', data: report('2026-11-15', 5, 10) },
      ],
      '2026-11-01',
      '2026-11-30',
    );
    assert.deepEqual(days.map((d) => [d.date, d.kwh]), [['2026-11-15', 5]]);
  });

  it('works out kWh per degree-day on the days that have both, without power cuts', () => {
    const days = heatingDays(
      [
        { date: '2026-12-11', data: report('2026-12-10', 6, 12) },
        { date: '2026-12-12', data: report('2026-12-11', 4, 8) },
        { date: '2026-12-13', data: report('2026-12-12', 2, 10, true) },
        { date: '2026-12-14', data: report('2026-12-13', null, 10) },
      ],
      '2026-12-01',
      '2026-12-31',
    );
    assert.deepEqual(periodKwhPerDegreeDay(days), { value: 0.5, days: 2 });
    assert.equal(periodKwhPerDegreeDay([]), null);
  });

  it('opens a cycle with time around it', () => {
    assert.deepEqual(cycleSpan(10_000, 10_600), { from: 10_000 - 1200, to: 10_600 + 1200 });
    assert.deepEqual(cycleSpan(10_000, 10_000 + 4 * 3600), { from: 10_000 - 7200, to: 10_000 + 6 * 3600 });
  });
});
