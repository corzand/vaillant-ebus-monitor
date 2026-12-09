import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backfillDays, localDays, type BackfillDeps } from '../../src/solaredge/backfill.ts';
import type { Tokens } from '../../src/solaredge/client.ts';
import { solarCallsThisMonth, solarRows } from '../../src/solaredge/sync.ts';
import { openDb, type Db } from '../../src/store/db.ts';

const NOW = Date.parse('2026-12-09T17:45:00+01:00') / 1000;

describe('localDays', () => {
  it('runs from local midnight to local midnight, 25 h on the autumn clock change', () => {
    const days = localDays('2026-10-24', '2026-10-26');
    assert.deepEqual(days.map((d) => d.date), ['2026-10-24', '2026-10-25', '2026-10-26']);
    assert.equal(days[0]!.from, Date.parse('2026-10-24T00:00:00+02:00') / 1000);
    assert.equal(days[1]!.to - days[1]!.from, 25 * 3600);
    assert.equal(days[2]!.to - days[2]!.from, 24 * 3600);
    assert.equal(days[0]!.to, days[1]!.from);
  });

  it('refuses malformed dates and gives nothing for an inverted range', () => {
    assert.throws(() => localDays('13/11/2026', '2026-11-14'));
    assert.deepEqual(localDays('2026-11-14', '2026-11-13'), []);
  });
});

describe('backfillDays', () => {
  let db: Db;
  let tokens: Tokens | null;
  let calls: string[];
  let sleeps: number[];
  let status429: number;

  /** Answers one quarter inside the requested day and one 15 minutes before it. */
  const fetchFn = (async (url: string) => {
    calls.push(url);
    if (status429 > 0) {
      status429--;
      return new Response('{}', { status: 429 });
    }
    const from = new URL(url).searchParams.get('from')!;
    const start = Date.parse(from);
    const values = [
      { timestamp: new Date(start - 900_000).toISOString(), value: 7 },
      { timestamp: new Date(start).toISOString(), value: 5 },
    ];
    if (url.includes('/energy?')) return Response.json({ values });
    if (url.includes('/meters/')) return Response.json({ meters: { m: { importEnergy: { values }, exportEnergy: { values } } } });
    return Response.json({ storage: {} });
  }) as unknown as typeof fetch;

  const deps = (over: Partial<BackfillDeps> = {}): BackfillDeps => ({
    db,
    siteId: '42',
    monthlyCalls: 1800,
    readTokens: () => tokens,
    now: () => NOW,
    log: () => {},
    fetchFn,
    sleep: async (ms) => void sleeps.push(ms),
    ...over,
  });

  beforeEach(() => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-backfill-')), 'b.db'));
    tokens = { accessToken: 'a', refreshToken: 'r', expiresAt: NOW + 7200 };
    calls = [];
    sleeps = [];
    status429 = 0;
  });

  it('stores only the quarters of each day, three calls per day, counted in the month', async () => {
    const days = localDays('2026-11-13', '2026-11-14');
    const result = await backfillDays(days, deps());
    assert.deepEqual(result, { days: 2, quarters: 2 });
    assert.equal(calls.length, 6);
    assert.ok(calls.every((c) => c.includes('/v2/sites/42/')));
    assert.deepEqual(solarRows(db, 0, NOW).map((r) => r.ts), days.map((d) => d.from));
    assert.equal(solarCallsThisMonth(db, NOW), 6);
    assert.ok(sleeps.length >= 5 && sleeps.every((ms) => ms > 0 && ms <= 7000), 'calls are spaced');
  });

  it('never refreshes: stops when the app token is about to expire', async () => {
    tokens = { accessToken: 'a', refreshToken: 'r', expiresAt: NOW + 600 };
    const result = await backfillDays(localDays('2026-11-13', '2026-11-13'), deps());
    assert.equal(result.days, 0);
    assert.match(result.stopped!, /quasi scaduto/);
    assert.equal(calls.length, 0);
  });

  it('refuses to start when the month has not enough calls left', async () => {
    const result = await backfillDays(localDays('2026-11-01', '2026-11-30'), deps({ monthlyCalls: 50 }));
    assert.match(result.stopped!, /servono 90 chiamate/);
    assert.equal(calls.length, 0);
  });

  it('waits a minute and retries once on 429', async () => {
    status429 = 1;
    const result = await backfillDays(localDays('2026-11-13', '2026-11-13'), deps());
    assert.equal(result.days, 1);
    assert.ok(sleeps.includes(60_000));
    assert.equal(calls.length, 4);
  });

  it('stops at the first failing day and says why', async () => {
    status429 = 2;
    const result = await backfillDays(localDays('2026-11-13', '2026-11-14'), deps());
    assert.equal(result.days, 0);
    assert.match(result.stopped!, /2026-11-13: SolarEdge energy: HTTP 429/);
  });
});
