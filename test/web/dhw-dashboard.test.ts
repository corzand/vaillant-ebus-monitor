import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { averageRun, longestRun, withGaps } from '../../web/src/dhw.ts';

describe('dashboard: water heater', () => {
  it('breaks the line where readings are missing', () => {
    assert.deepEqual(withGaps([0, 60, 120, 600, 660], [1, 2, 3, 4, 5], 180), {
      ts: [0, 60, 120, 121, 600, 660],
      values: [1, 2, 3, null, 4, 5],
    });
  });

  it('leaves a continuous series alone', () => {
    assert.deepEqual(withGaps([0, 60], [1, 2], 180), { ts: [0, 60], values: [1, 2] });
    assert.deepEqual(withGaps([], [], 180), { ts: [], values: [] });
  });
});

describe('recirculation runs', () => {
  it('finds the longest run', () => {
    assert.equal(longestRun([{ start: 0, end: 300 }, { start: 1000, end: 2500 }, { start: 3000, end: 3100 }]), 1500);
    assert.equal(longestRun([]), 0);
    assert.equal(averageRun([{ start: 0, end: 300 }, { start: 1000, end: 1600 }]), 450);
    assert.equal(averageRun([]), null);
  });
});
