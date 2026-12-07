import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { reportWindow, timeZoneOffsetSec } from '../../src/analytics/time.ts';

const utc = (iso: string) => Date.parse(iso) / 1000;
const hours = (w: { start: number; end: number }) => (w.end - w.start) / 3600;

describe('timeZoneOffsetSec', () => {
  it('is +1 h in winter and +2 h in summer in Italy', () => {
    assert.equal(timeZoneOffsetSec(utc('2026-01-15T12:00:00Z'), 'Europe/Rome'), 3600);
    assert.equal(timeZoneOffsetSec(utc('2026-07-15T12:00:00Z'), 'Europe/Rome'), 7200);
  });
});

describe('reportWindow', () => {
  it('covers 08:00 → 08:00 local time on a normal day', () => {
    const w = reportWindow('2026-11-12');
    assert.equal(w.start, utc('2026-11-11T07:00:00Z'));
    assert.equal(w.end, utc('2026-11-12T07:00:00Z'));
    assert.equal(hours(w), 24);
  });

  it('lasts 23 hours across the spring clock change (29 March 2026)', () => {
    const w = reportWindow('2026-03-29');
    assert.equal(w.start, utc('2026-03-28T07:00:00Z'));
    assert.equal(w.end, utc('2026-03-29T06:00:00Z'));
    assert.equal(hours(w), 23);
  });

  it('lasts 25 hours across the autumn clock change (25 October 2026)', () => {
    const w = reportWindow('2026-10-25');
    assert.equal(w.start, utc('2026-10-24T06:00:00Z'));
    assert.equal(w.end, utc('2026-10-25T07:00:00Z'));
    assert.equal(hours(w), 25);
  });

  it('is back to 24 hours the day after a clock change', () => {
    assert.equal(hours(reportWindow('2026-03-30')), 24);
    assert.equal(hours(reportWindow('2026-10-26')), 24);
  });

  it('works across month and year boundaries', () => {
    assert.equal(reportWindow('2026-01-01').start, utc('2025-12-31T07:00:00Z'));
  });

  it('rejects malformed dates', () => {
    assert.throws(() => reportWindow('12/11/2026'));
  });
});
