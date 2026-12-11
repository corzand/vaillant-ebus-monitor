import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withGaps } from '../../web/src/dhw.ts';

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
