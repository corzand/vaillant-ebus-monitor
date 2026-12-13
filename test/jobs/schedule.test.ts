import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nextWeekly } from '../../src/jobs/schedule.ts';

// Local times: the container runs with TZ=Europe/Rome; the test only relies on the process's own zone.
const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);

describe('weekly schedule', () => {
  it('finds the next Friday at 07:30', () => {
    assert.deepEqual(nextWeekly(local(2026, 12, 13, 17, 0), 5, 7, 30), local(2026, 12, 18, 7, 30), 'from a Sunday');
    assert.deepEqual(nextWeekly(local(2026, 12, 18, 7, 0), 5, 7, 30), local(2026, 12, 18, 7, 30), 'the same Friday, earlier');
    assert.deepEqual(nextWeekly(local(2026, 12, 18, 7, 30), 5, 7, 30), local(2026, 12, 25, 7, 30), 'not twice at the same time');
    assert.deepEqual(nextWeekly(local(2026, 12, 18, 9, 0), 5, 7, 30), local(2026, 12, 25, 7, 30), 'the same Friday, later');
  });

  it('keeps the local time across a clock change', () => {
    const next = nextWeekly(local(2027, 3, 26, 9, 0), 5, 7, 30);
    assert.deepEqual([next.getDate(), next.getHours(), next.getMinutes()], [2, 7, 30]);
  });
});
