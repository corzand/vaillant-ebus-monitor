import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hourlyAggregate } from '../../src/analytics/aggregate.ts';

const H = Date.UTC(2026, 10, 12, 6, 0) / 1000;

describe('hourlyAggregate', () => {
  it('computes average, minimum, maximum and count per UTC hour', () => {
    const stats = hourlyAggregate([
      { ts: H, value: 24 },
      { ts: H + 60, value: 26 },
      { ts: H + 3599, value: 25 },
      { ts: H + 3600, value: 30 },
    ]);
    assert.deepEqual(stats, [
      { hour: H, avg: 25, min: 24, max: 26, count: 3 },
      { hour: H + 3600, avg: 30, min: 30, max: 30, count: 1 },
    ]);
  });

  it('ignores unreadable values and omits hours without data', () => {
    const stats = hourlyAggregate([
      { ts: H + 7200, value: 1 },
      { ts: H, value: null },
      { ts: H + 60, value: 2 },
    ]);
    assert.deepEqual(stats.map((s) => [s.hour, s.count]), [
      [H, 1],
      [H + 7200, 1],
    ]);
  });

  it('keeps the two distinct 02:00–03:00 local hours of the autumn clock change apart', () => {
    const firstTwoAm = Date.parse('2026-10-25T00:00:00Z') / 1000; // 02:00 CEST
    const secondTwoAm = Date.parse('2026-10-25T01:00:00Z') / 1000; // 02:00 CET
    const stats = hourlyAggregate([
      { ts: firstTwoAm + 60, value: 1 },
      { ts: secondTwoAm + 60, value: 3 },
    ]);
    assert.equal(stats.length, 2);
  });
});
