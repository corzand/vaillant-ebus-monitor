import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  daysOf,
  fromLocalInput,
  fromQuery,
  MIN_ZOOM_SEC,
  resolve,
  samePeriod,
  seasonStart,
  spanError,
  toLocalInput,
  toQuery,
  zoomSpan,
} from '../../web/src/period.ts';

// Dashboard times are local: expected values are built in the local time zone, so the tests pass in any.
const local = (y: number, m: number, d: number, h = 0, min = 0) => Math.floor(new Date(y, m - 1, d, h, min).getTime() / 1000);

describe('dashboard period', () => {
  it('resolves presets against the clock, ending a minute from now', () => {
    const now = local(2026, 11, 16, 10, 30);
    assert.deepEqual(resolve({ preset: '1' }, now), { from: now + 60 - 86_400, to: now + 60 });
    assert.deepEqual(resolve({ preset: '7' }, now), { from: now + 60 - 7 * 86_400, to: now + 60 });
    assert.deepEqual(resolve({ preset: 'season' }, now), { from: local(2026, 10, 1), to: now + 60 });
    assert.deepEqual(resolve({ from: 100, to: 200 }, now), { from: 100, to: 200 });
  });

  it('starts the season on 1 October, last year until the next October', () => {
    assert.equal(seasonStart(local(2026, 10, 1, 0, 0)), local(2026, 10, 1));
    assert.equal(seasonStart(local(2026, 12, 31, 23)), local(2026, 10, 1));
    assert.equal(seasonStart(local(2027, 3, 15)), local(2026, 10, 1));
    // September is still the previous season: never a start in the future.
    assert.equal(seasonStart(local(2027, 9, 20)), local(2026, 10, 1));
  });

  it('compares periods', () => {
    assert.ok(samePeriod({ preset: '7' }, { preset: '7' }));
    assert.ok(!samePeriod({ preset: '7' }, { preset: '30' }));
    assert.ok(!samePeriod({ preset: '1' }, { from: 1, to: 2 }));
    assert.ok(samePeriod({ from: 1, to: 2 }, { from: 1, to: 2 }));
    assert.ok(!samePeriod({ from: 1, to: 2 }, { from: 1, to: 3 }));
  });

  it('refuses empty, reversed and too long spans', () => {
    assert.equal(spanError({ from: 100, to: 200 }), null);
    assert.match(spanError({ from: 200, to: 200 }) ?? '', /dopo/);
    assert.match(spanError({ from: 300, to: 200 }) ?? '', /dopo/);
    assert.match(spanError({ from: 0, to: 401 * 86_400 }) ?? '', /400 giorni/);
  });

  it('turns a drag into an ordered span on whole minutes', () => {
    const a = local(2026, 11, 15, 10, 0) + 17;
    const b = local(2026, 11, 15, 14, 30) - 5;
    assert.deepEqual(zoomSpan(b, a), { from: local(2026, 11, 15, 10, 0), to: local(2026, 11, 15, 14, 30) });
  });

  it('widens a very narrow drag around its centre', () => {
    const middle = local(2026, 11, 15, 12, 0);
    const span = zoomSpan(middle - 60, middle + 60);
    assert.equal(span.to - span.from, MIN_ZOOM_SEC);
    assert.equal((span.from + span.to) / 2, middle);
  });

  it('round-trips datetime-local values in local time', () => {
    const t = local(2026, 11, 5, 7, 9);
    assert.equal(toLocalInput(t), '2026-11-05T07:09');
    assert.equal(fromLocalInput('2026-11-05T07:09'), t);
    assert.equal(fromLocalInput('2026-11-05T07:09:30'), t + 30);
  });

  it('rejects empty and impossible dates', () => {
    assert.equal(fromLocalInput(''), null);
    assert.equal(fromLocalInput('2026-11-05'), null);
    assert.equal(fromLocalInput('2026-02-31T10:00'), null);
    assert.equal(fromLocalInput('domani'), null);
  });

  it('lists the calendar days a span touches', () => {
    assert.deepEqual(daysOf({ from: local(2026, 11, 15, 10), to: local(2026, 11, 16, 10) }), { first: '2026-11-15', last: '2026-11-16' });
    // Ending at midnight does not touch the next day.
    assert.deepEqual(daysOf({ from: local(2026, 11, 15), to: local(2026, 11, 16) }), { first: '2026-11-15', last: '2026-11-15' });
  });

  it('shifts days across months and the daylight-saving change', () => {
    assert.equal(addDays('2026-11-30', 1), '2026-12-01');
    assert.equal(addDays('2026-03-01', -1), '2026-02-28');
    assert.equal(addDays('2026-10-24', 1), '2026-10-25');
    assert.equal(addDays('2026-10-25', 1), '2026-10-26');
    assert.equal(addDays('2026-03-29', 1), '2026-03-30');
  });

  it('writes and reads the period in the address', () => {
    assert.equal(toQuery({ preset: 'season' }), 'range=season');
    const span = { from: local(2026, 11, 15, 10), to: local(2026, 11, 15, 14, 30) };
    assert.equal(toQuery(span), 'from=2026-11-15T10:00&to=2026-11-15T14:30');
    assert.deepEqual(fromQuery(`?${toQuery(span)}`), span);
    assert.deepEqual(fromQuery('?range=7'), { preset: '7' });
    // The old bookmarks (?range=1) keep working; anything else is ignored.
    assert.deepEqual(fromQuery('?range=1'), { preset: '1' });
    assert.equal(fromQuery('?range=90'), null);
    assert.equal(fromQuery(''), null);
    assert.equal(fromQuery('?from=2026-11-15T14:00&to=2026-11-15T10:00'), null);
    // Also when a browser or a chat app encodes the colons.
    assert.deepEqual(fromQuery('?from=2026-11-15T10%3A00&to=2026-11-15T14%3A30'), span);
  });
});
