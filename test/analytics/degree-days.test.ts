import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { degreeDays, kwhPerDegreeDay, mean } from '../../src/analytics/degree-days.ts';

describe('degreeDays', () => {
  it('is 20 minus the mean outdoor temperature', () => {
    assert.equal(degreeDays(10), 10);
    assert.equal(degreeDays(15.5), 4.5);
  });

  it('is zero on days with a mean of 20 °C or more', () => {
    assert.equal(degreeDays(20), 0);
    assert.equal(degreeDays(23), 0);
  });
});

describe('kwhPerDegreeDay', () => {
  it('normalises energy as in the brief: kWh ÷ (20 − mean outdoor)', () => {
    // Old setup: ~4 kWh/day. At a 10 °C mean that is 0.4 kWh per degree-day.
    assert.equal(kwhPerDegreeDay(4, 10), 0.4);
  });

  it('is null when there are no degree-days', () => {
    assert.equal(kwhPerDegreeDay(1, 21), null);
  });
});

describe('mean', () => {
  it('ignores unreadable values', () => {
    assert.equal(mean([10, null, 12]), 11);
  });

  it('is null without values', () => {
    assert.equal(mean([]), null);
    assert.equal(mean([null, null]), null);
  });
});
