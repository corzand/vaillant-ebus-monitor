import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { easterSunday, isHoliday, timeBand } from '../../src/tariff/bands.ts';

/** UTC seconds of a local time in Italy, written with its offset. */
const at = (iso: string) => Date.parse(iso) / 1000;

describe('time bands F1, F2, F3', () => {
  it('finds Easter Sunday', () => {
    assert.deepEqual(easterSunday(2024), { month: 3, day: 31 });
    assert.deepEqual(easterSunday(2025), { month: 4, day: 20 });
    assert.deepEqual(easterSunday(2026), { month: 4, day: 5 });
    assert.deepEqual(easterSunday(2027), { month: 3, day: 28 });
    assert.deepEqual(easterSunday(2000), { month: 4, day: 23 });
  });

  it('knows the national holidays, Easter Monday included', () => {
    assert.ok(isHoliday(2026, 4, 6), 'Easter Monday 2026');
    assert.ok(!isHoliday(2026, 4, 7));
    assert.ok(isHoliday(2027, 3, 29), 'Easter Monday 2027');
    for (const [m, d] of [[1, 1], [1, 6], [4, 25], [5, 1], [6, 2], [8, 15], [11, 1], [12, 8], [12, 25], [12, 26]] as const) {
      assert.ok(isHoliday(2026, m, d), `${d}/${m}`);
    }
    assert.ok(!isHoliday(2026, 12, 24));
  });

  it('splits a weekday into F3, F2, F1, F2, F3', () => {
    // Wednesday 9 December 2026, winter time.
    assert.equal(timeBand(at('2026-12-09T06:45:00+01:00')), 'F3');
    assert.equal(timeBand(at('2026-12-09T07:00:00+01:00')), 'F2');
    assert.equal(timeBand(at('2026-12-09T07:45:00+01:00')), 'F2');
    assert.equal(timeBand(at('2026-12-09T08:00:00+01:00')), 'F1');
    assert.equal(timeBand(at('2026-12-09T18:45:00+01:00')), 'F1');
    assert.equal(timeBand(at('2026-12-09T19:00:00+01:00')), 'F2');
    assert.equal(timeBand(at('2026-12-09T22:45:00+01:00')), 'F2');
    assert.equal(timeBand(at('2026-12-09T23:00:00+01:00')), 'F3');
  });

  it('has no F1 on Saturday, only F3 on Sunday and on holidays', () => {
    assert.equal(timeBand(at('2026-12-12T06:45:00+01:00')), 'F3');
    assert.equal(timeBand(at('2026-12-12T10:00:00+01:00')), 'F2');
    assert.equal(timeBand(at('2026-12-12T23:00:00+01:00')), 'F3');
    assert.equal(timeBand(at('2026-12-13T12:00:00+01:00')), 'F3');
    assert.equal(timeBand(at('2026-12-08T10:00:00+01:00')), 'F3', 'Tuesday 8 December');
    assert.equal(timeBand(at('2026-04-06T10:00:00+02:00')), 'F3', 'Easter Monday');
  });

  it('follows local time across the clock changes', () => {
    // Monday after the spring change: 08:00 summer time is F1, 07:45 is F2.
    assert.equal(timeBand(at('2026-03-30T07:45:00+02:00')), 'F2');
    assert.equal(timeBand(at('2026-03-30T08:00:00+02:00')), 'F1');
    // Monday after the autumn change.
    assert.equal(timeBand(at('2026-10-26T07:45:00+01:00')), 'F2');
    assert.equal(timeBand(at('2026-10-26T19:00:00+01:00')), 'F2');
    // The day of the change itself (a Sunday) is F3 at any hour, on both sides of the change.
    assert.equal(timeBand(at('2026-10-25T02:30:00+02:00')), 'F3');
    assert.equal(timeBand(at('2026-10-25T02:30:00+01:00')), 'F3');
  });
});
