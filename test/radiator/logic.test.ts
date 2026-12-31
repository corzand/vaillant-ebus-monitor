import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isRestDay, MIN_PAUSE_SEC, RadiatorLogic, windowAt } from '../../src/radiator/logic.ts';
import { DEFAULT_SETTINGS } from '../../src/radiator/settings.ts';

/** A winter instant in the home's local time. */
const at = (local: string) => Date.parse(`${local}:00+01:00`) / 1000;
const HOUR = 3600;
// Wednesday: 07:00–08:00 heating ahead, 19:00–22:00 with somebody at home.
const MORNING = at('2026-12-16T07:10');
const EVENING = at('2026-12-16T19:10');

describe('radiator hours', () => {
  it('tell working days from Saturdays, Sundays and national holidays', () => {
    assert.equal(isRestDay(at('2026-12-16T12:00')), false);
    assert.equal(isRestDay(at('2026-12-19T12:00')), true, 'Saturday');
    assert.equal(isRestDay(at('2026-12-20T12:00')), true, 'Sunday');
    assert.equal(isRestDay(at('2026-12-08T12:00')), true, 'a Tuesday, the Immaculate Conception');
    assert.equal(isRestDay(at('2027-03-29T12:00') - HOUR), true, 'Easter Monday');
    assert.equal(isRestDay(at('2027-01-01T00:00')), true, 'from local midnight');
    assert.equal(isRestDay(at('2027-01-01T00:00') - 1), false);
  });

  it('give the window under way and its end, start included and end excluded', () => {
    assert.deepEqual(windowAt(DEFAULT_SETTINGS, MORNING + 30), { fromMin: 420, toMin: 480, ahead: true, end: at('2026-12-16T08:00') });
    assert.ok(windowAt(DEFAULT_SETTINGS, at('2026-12-16T07:00')));
    assert.equal(windowAt(DEFAULT_SETTINGS, at('2026-12-16T08:00')), null);
    assert.equal(windowAt(DEFAULT_SETTINGS, at('2026-12-16T06:59')), null);
    assert.equal(windowAt(DEFAULT_SETTINGS, at('2026-12-19T07:10')), null, 'on a Saturday the hours are others');
    assert.equal(windowAt(DEFAULT_SETTINGS, at('2026-12-19T09:00'))!.end, at('2026-12-19T10:00'));
    // In summer time the same wall-clock hours hold.
    assert.equal(windowAt(DEFAULT_SETTINGS, Date.parse('2026-07-15T07:10:00+02:00') / 1000)!.end, Date.parse('2026-07-15T08:00:00+02:00') / 1000);
  });
});

describe('RadiatorLogic', () => {
  let logic: RadiatorLogic;
  const decide = (now: number, temp: number | null, quietSec: number | null = 600, out = false) => logic.decide(now, { temp, lastMotion: quietSec === null ? null : now - quietSec, out });
  const idle = (reason: string) => ({ heat: false, reason });
  const HEAT = { heat: true, reason: 'window' };

  beforeEach(() => {
    logic = new RadiatorLogic(DEFAULT_SETTINGS); // 21 °C, 0.5 °C below to start again
  });

  it('starts below the lower threshold and stops at the target', () => {
    assert.deepEqual(decide(MORNING, 20.6), idle('warm'));
    assert.deepEqual(decide(MORNING, 20.5), idle('warm'));
    assert.deepEqual(decide(MORNING, 20.4), HEAT);
    logic.started();
    assert.deepEqual(decide(MORNING + 60, 20.9), HEAT, 'on up to the target');
    assert.deepEqual(decide(MORNING + 120, 21), idle('warm'));
    logic.stopped(MORNING + 120);
    assert.deepEqual(decide(MORNING + 1200, 20.6), idle('warm'), 'then waits to cool');
    assert.deepEqual(decide(MORNING + 1800, 20.4), HEAT);
  });

  it('waits a few minutes between a stop and a start', () => {
    logic.stopped(MORNING);
    assert.deepEqual(decide(MORNING + MIN_PAUSE_SEC - 1, 19), idle('pause'));
    assert.deepEqual(decide(MORNING + MIN_PAUSE_SEC, 19), HEAT);
  });

  it('does not heat outside the hours, nor without a temperature', () => {
    assert.deepEqual(decide(at('2026-12-16T12:00'), 17), idle('hours'));
    assert.deepEqual(decide(MORNING, null), idle('no_temp'));
    logic.started();
    assert.deepEqual(decide(at('2026-12-16T08:00'), 17), idle('hours'), 'the end of the window ends a run');
  });

  it('heats ahead in the morning unless nobody has been seen for long', () => {
    assert.deepEqual(decide(MORNING, 19, 8 * HOUR), HEAT);
    assert.deepEqual(decide(MORNING, 19, 12 * HOUR), idle('away'));
    assert.deepEqual(decide(MORNING, 19, null), idle('away'), 'no motion ever seen');
  });

  it('waits for somebody in the evening', () => {
    assert.deepEqual(decide(EVENING, 19, 10 * HOUR), idle('nobody'));
    assert.deepEqual(decide(EVENING, 19, 2 * HOUR), HEAT);
    logic.started();
    assert.deepEqual(decide(EVENING, 19, 3 * HOUR), idle('nobody'), 'gone out again');
    assert.deepEqual(decide(EVENING, 19, 13 * HOUR), idle('away'));
  });

  it('does not heat while the household says it is out, unless asked', () => {
    assert.deepEqual(decide(MORNING, 18, 600, true), idle('out'));
    assert.deepEqual(decide(at('2026-12-16T12:00'), 18, 600, true), idle('out'), 'said also outside the hours');
    logic.boost(MORNING + 1800);
    assert.deepEqual(decide(MORNING, 18, 600, true), { heat: true, reason: 'boost' });
  });

  it('"heat now" ignores the hours and who is at home, not the target nor a missing temperature', () => {
    const noon = at('2026-12-16T12:00');
    logic.stopped(noon - 60);
    logic.boost(noon + 1800);
    assert.equal(logic.boostUntil(noon), noon + 1800);
    assert.deepEqual(decide(noon, 20.8, null), { heat: true, reason: 'boost' }, 'at once, also just below the target');
    assert.deepEqual(decide(noon, 21, null), idle('warm'));
    assert.deepEqual(decide(noon, null), idle('no_temp'));
    assert.deepEqual(decide(noon + 1800, 19), idle('hours'));
    logic.boost(noon + 3600);
    logic.cancelBoost();
    assert.deepEqual(decide(noon, 19), idle('hours'));
  });

  it('leaves it off for the rest of the window when switched off by hand', () => {
    logic.started();
    logic.hold(EVENING, 'by_hand');
    assert.deepEqual(decide(EVENING + HOUR, 18), idle('by_hand'));
    assert.deepEqual(decide(at('2026-12-17T07:10'), 18), HEAT, 'the next window is another story');
    logic.hold(at('2026-12-17T19:10'), 'by_hand');
    logic.boost(at('2026-12-17T20:00'));
    assert.deepEqual(decide(at('2026-12-17T19:11'), 18), { heat: true, reason: 'boost' }, 'unless asked');
  });
});
