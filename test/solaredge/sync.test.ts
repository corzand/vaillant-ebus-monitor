import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger } from '../../src/log.ts';
import type { Notifier } from '../../src/notify/notifier.ts';
import { TokenFile } from '../../src/solaredge/client.ts';
import { solarRows, SolarSync, storeQuarters } from '../../src/solaredge/sync.ts';
import { openDb, type Db } from '../../src/store/db.ts';

const NOW = Date.parse('2026-12-09T16:37:00+01:00') / 1000;
const Q = Date.parse('2026-12-09T15:30:00+01:00');
const iso = (ms: number) => new Date(ms).toISOString();
const one = (v: number | null) => ({ values: [{ timestamp: iso(Q), value: v }] });

interface Call {
  url: string;
  body: any;
}

/** Fake SolarEdge cloud: answers tokens and the three series; `tokenStatus` / `dataStatus` force errors. */
function fakeCloud() {
  const state = { calls: [] as Call[], tokenStatus: 200, dataStatus: 200, issued: 0, pv: 12 as number | null };
  const fetchFn = (async (url: string, init?: RequestInit) => {
    state.calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : undefined });
    if (url.includes('/oauth2/token')) {
      if (state.tokenStatus !== 200) return new Response('{}', { status: state.tokenStatus });
      state.issued++;
      return Response.json({ access_token: `a${state.issued}`, refresh_token: `r${state.issued}`, expires_in: 7200 });
    }
    if (state.dataStatus !== 200) return new Response('{}', { status: state.dataStatus });
    if (url.includes('/energy?')) return Response.json(one(state.pv));
    if (url.includes('/meters/telemetry?')) return Response.json({ meters: { m: { importEnergy: one(100), exportEnergy: one(0) } } });
    return Response.json({ storage: { b: { chargeEnergy: one(0), dischargeEnergy: one(20), remainingEnergy: one(800), stateOfEnergy: one(0.1) } } });
  }) as typeof fetch;
  return { state, fetchFn };
}

describe('SolarSync', () => {
  let db: Db;
  let tokens: TokenFile;
  let mails: string[];
  let cloud: ReturnType<typeof fakeCloud>;
  let sync: SolarSync;
  const notifier: Notifier = { send: async (subject) => void mails.push(subject) };

  const make = (monthlyCalls = 1800) =>
    new SolarSync({
      db,
      tokens,
      notifier,
      log: silentLogger,
      config: { clientId: 'c', clientSecret: 's', siteId: '42', intervalSec: 7200, monthlyCalls },
      fetchFn: cloud.fetchFn,
    });

  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'pdc-solar-'));
    db = openDb(join(dir, 'solar.db'));
    tokens = new TokenFile(join(dir, 'token.json'));
    mails = [];
    cloud = fakeCloud();
    sync = make();
  });

  it('asks once for the authorization and calls nothing without tokens', async () => {
    assert.deepEqual(await sync.tick(NOW), { action: 'unauthorized' });
    assert.deepEqual(await sync.tick(NOW + 3600), { action: 'unauthorized' });
    assert.equal(mails.length, 1);
    assert.equal(cloud.state.calls.length, 0);
  });

  it('refreshes the token, saves the rotated one, stores the quarters', async () => {
    tokens.write({ accessToken: '', refreshToken: 'r0', expiresAt: 0 });
    const result = await sync.tick(NOW);
    assert.equal(result.action, 'updated');
    assert.equal(cloud.state.calls[0]!.body.refresh_token, 'r0');
    assert.deepEqual(tokens.read(), { accessToken: 'a1', refreshToken: 'r1', expiresAt: NOW + 7200 });
    assert.ok(cloud.state.calls.slice(1).every((c) => c.url.includes('/v2/sites/42/')));
    const rows = solarRows(db, 0, NOW);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.loadWh, 12 + 100 + 20 - 0 - 0);
    assert.equal(sync.status(NOW).callsThisMonth, 4);
  });

  it('first reads the last week, then from two hours before the previous end', async () => {
    tokens.write({ accessToken: 'a', refreshToken: 'r', expiresAt: NOW + 7200 });
    const first = await sync.tick(NOW);
    // Never longer than the API's one-week limit for quarter-hour requests, even after rounding `from` down.
    assert.ok(first.action === 'updated' && first.to === NOW && first.to - first.from < 7 * 86_400 && first.to - first.from > 7 * 86_400 - 1800);
    const second = await sync.tick(NOW + 7200);
    assert.ok(second.action === 'updated');
    assert.equal(second.from, Math.floor((NOW - 7200) / 900) * 900);
    assert.equal(second.to, NOW + 7200);
  });

  it('waits for the interval, unless forced', async () => {
    tokens.write({ accessToken: 'a', refreshToken: 'r', expiresAt: NOW + 99_999 });
    await sync.tick(NOW);
    assert.deepEqual(await sync.tick(NOW + 3600), { action: 'waiting' });
    // The hourly job may run a few seconds early: two hours minus a little still counts.
    assert.equal((await sync.tick(NOW + 7200 - 60)).action, 'updated');
    assert.equal((await sync.tick(NOW + 7300, true)).action, 'updated');
  });

  it('stops at the monthly budget and says so once', async () => {
    sync = make(6);
    tokens.write({ accessToken: 'a', refreshToken: 'r', expiresAt: NOW + 99_999 });
    assert.equal((await sync.tick(NOW)).action, 'updated');
    assert.deepEqual(await sync.tick(NOW + 7200), { action: 'over_budget', calls: 3 });
    await sync.tick(NOW + 14_400);
    assert.equal(mails.length, 1);
  });

  it('drops the tokens and asks again when the refresh token is refused', async () => {
    tokens.write({ accessToken: '', refreshToken: 'old', expiresAt: 0 });
    cloud.state.tokenStatus = 400;
    assert.deepEqual(await sync.tick(NOW), { action: 'unauthorized' });
    assert.equal(tokens.read(), null);
    assert.equal(mails.length, 1);
  });

  it('refreshes next time when an access token is refused early', async () => {
    tokens.write({ accessToken: 'a', refreshToken: 'r', expiresAt: NOW + 7200 });
    cloud.state.dataStatus = 401;
    const result = await sync.tick(NOW);
    assert.equal(result.action, 'failed');
    assert.equal(tokens.read()!.expiresAt, 0);
    assert.equal(sync.status(NOW).lastError, 'SolarEdge energy: HTTP 401');
  });

  it('never replaces a stored value with a missing one', () => {
    const ts = Q / 1000;
    storeQuarters(db, [{ ts, pvWh: 50, importWh: 1, exportWh: 0, chargeWh: 0, dischargeWh: 0, batteryWh: 9, batterySoe: 0.5 }]);
    storeQuarters(db, [{ ts, pvWh: null, importWh: 2, exportWh: null, chargeWh: null, dischargeWh: null, batteryWh: null, batterySoe: null }]);
    const [row] = solarRows(db, ts, ts + 900);
    assert.equal(row!.pvWh, 50);
    assert.equal(row!.importWh, 2);
    assert.equal(row!.batterySoe, 0.5);
  });

  describe('authorization', () => {
    const externalId = (link: string) => new URL(link).searchParams.get('external_id');

    it('exchanges the code of one of its own links, for its own site', async () => {
      const link = sync.startAuthorization(NOW);
      await sync.completeAuthorization({ code: 'k', siteId: '42', externalId: externalId(link), error: null }, NOW + 60);
      assert.equal(cloud.state.calls[0]!.body.code, 'k');
      assert.equal(tokens.read()!.refreshToken, 'r1');
    });

    it('refuses unknown or expired links and other sites', async () => {
      const link = sync.startAuthorization(NOW);
      const params = { code: 'k', siteId: '42', externalId: externalId(link), error: null };
      await assert.rejects(sync.completeAuthorization({ ...params, externalId: 'forged' }, NOW), /sconosciuto o scaduto/);
      await assert.rejects(sync.completeAuthorization({ ...params, siteId: '7' }, NOW), /impianto 7/);
      await assert.rejects(sync.completeAuthorization(params, NOW + 16 * 60), /sconosciuto o scaduto/);
      await assert.rejects(sync.completeAuthorization({ ...params, error: 'access_denied' }, NOW), /rifiutato/);
      assert.equal(cloud.state.calls.length, 0);
      assert.equal(tokens.read(), null);
    });

    it('a new authorization re-enables the reminder email', async () => {
      await sync.tick(NOW);
      const link = sync.startAuthorization(NOW);
      await sync.completeAuthorization({ code: 'k', siteId: '42', externalId: externalId(link), error: null }, NOW);
      tokens.clear();
      await sync.tick(NOW);
      assert.equal(mails.length, 2);
    });
  });
});
