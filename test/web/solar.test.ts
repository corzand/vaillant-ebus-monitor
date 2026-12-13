import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { silentLogger } from '../../src/log.ts';
import { TokenFile } from '../../src/solaredge/client.ts';
import { SolarSync, storeQuarters } from '../../src/solaredge/sync.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import { createWebServer } from '../../src/web/server.ts';
import { tariffConfig } from '../../src/config.ts';
import type { TariffProvider } from '../../src/tariff/arera.ts';
import { storeScan, type ScanResult } from '../../src/offers/scan.ts';

const NOW = Math.floor(Date.now() / 1000);
const QUARTER = Math.floor((NOW - 3600) / 900) * 900;

describe('web server, photovoltaic routes', () => {
  let dir: string;
  let db: Db;
  const servers: Server[] = [];
  let withSolar: string;
  let without: string;
  let tokenCalls = 0;

  let withTariff: string;
  const listen = async (solar?: SolarSync, tariff?: TariffProvider) => {
    const tk = new TimeKeeper(() => true);
    const store = new Store(db, {}, tk, { maxPendingSec: 3600 });
    const acquisition = { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition;
    const staticDir = join(dir, 'dist');
    const server = createWebServer({ db, store, acquisition, catalog: {}, timeKeeper: tk, staticDir, log: silentLogger, ...(solar ? { solar } : {}), ...(tariff ? { tariff } : {}) });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-web-solar-'));
    mkdirSync(join(dir, 'dist'));
    db = openDb(join(dir, 'web.db'));
    storeQuarters(db, [{ ts: QUARTER, pvWh: 10, importWh: 100, exportWh: 0, chargeWh: 0, dischargeWh: 5, batteryWh: 800, batterySoe: 0.1 }]);
    // Tokens for the callback; empty series for the first update that follows it.
    const fetchFn = (async (url: string) => {
      if (!url.includes('/oauth2/token')) return Response.json({});
      tokenCalls++;
      return Response.json({ access_token: 'a', refresh_token: 'r', expires_in: 7200 });
    }) as unknown as typeof fetch;
    const solar = new SolarSync({
      db,
      tokens: new TokenFile(join(dir, 'token.json')),
      notifier: { send: async () => {} },
      log: silentLogger,
      config: { clientId: 'client', clientSecret: 's', siteId: '42', intervalSec: 7200, monthlyCalls: 1800 },
      fetchFn,
    });
    withSolar = await listen(solar);
    without = await listen();
    const tariff = tariffConfig({ TARIFF_ENERGY_EUR_KWH: '0.20', TARIFF_SUPPLY_EUR_YEAR: '120', TARIFF_VAT: '0.10' })!;
    withTariff = await listen(solar, { current: () => tariff, regulatedUntil: () => '2026-11' });
  });

  after(async () => {
    for (const s of servers) await new Promise<void>((resolve) => s.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers 404 when SolarEdge is not configured', async () => {
    assert.equal((await fetch(`${without}/api/solar`)).status, 404);
    assert.equal((await fetch(`${without}/solaredge/authorize`, { redirect: 'manual' })).status, 404);
  });

  it('returns the quarters with the house consumption and the link state', async () => {
    const r = await fetch(`${withSolar}/api/solar?from=${NOW - 7200}&to=${NOW}`);
    const body = (await r.json()) as any;
    assert.equal(r.status, 200);
    assert.equal(body.rows.length, 1);
    assert.equal(body.rows[0].loadWh, 115);
    assert.equal(body.rows[0].ev, null);
    assert.deepEqual(body.cars, []);
    assert.equal(body.status.authorized, false);
    assert.equal(body.cost, null, 'no tariff, no cost');
    assert.equal(body.rows[0].costEur, undefined);
  });

  it('with a tariff, gives each quarter its cost and the period its bill', async () => {
    const body = (await (await fetch(`${withTariff}/api/solar?from=${QUARTER}&to=${NOW}`)).json()) as any;
    assert.ok(Math.abs(body.rows[0].costEur - 0.1 * 0.2 * 1.1) < 1e-12);
    assert.ok(Math.abs(body.cost.variableEur - 0.022) < 1e-12);
    assert.equal(body.cost.last.ts, QUARTER);
    assert.equal(body.cost.from, QUARTER);
    assert.equal(body.cost.to, QUARTER + 900);
    assert.ok(body.cost.fixedEur > 0 && body.cost.fixedEur < 0.01, 'a quarter of 120 €/year');
    assert.ok(Math.abs(body.cost.totalEur - body.cost.variableEur - body.cost.fixedEur) < 1e-12);
    assert.equal(body.cost.regulatedUntil, '2026-11');
  });

  it('sums the house into bars with totals, and its bill with a tariff', async () => {
    const body = (await (await fetch(`${withSolar}/api/energy?from=${QUARTER}&to=${QUARTER + 3600}`)).json()) as any;
    assert.equal(body.until, QUARTER + 900, 'the end of the last complete quarter');
    assert.equal(body.bucket, 'quarter');
    assert.equal(body.bars.length, 1);
    assert.equal(body.bars[0].quarters, 1);
    assert.ok(Math.abs(body.bars[0].houseKwh - 0.115) < 1e-12);
    assert.ok(Math.abs(body.totals.houseKwh - 0.115) < 1e-12);
    assert.equal(body.totals.heatPump, null, 'no heat-pump readings');
    assert.equal(body.cost, null);
    assert.equal(body.waterHeater, false);

    const daily = (await (await fetch(`${withTariff}/api/energy?from=${QUARTER - 86_400 * 5}&to=${QUARTER + 3600}&bucket=day`)).json()) as any;
    assert.equal(daily.bucket, 'day');
    assert.equal(daily.bars.length, 1);
    assert.ok(Math.abs(daily.totals.eur.rest - 0.1 * 0.2 * 1.1) < 1e-12, 'the whole import cost goes to the rest');
    assert.equal(daily.cost.regulatedUntil, '2026-11');
    assert.equal((await fetch(`${withSolar}/api/energy?bucket=week`)).status, 400);
    assert.equal((await fetch(`${without}/api/energy`)).status, 404);
  });

  it('lists the charging sessions and the latest scan of the offers', async () => {
    assert.deepEqual(((await (await fetch(`${withSolar}/api/charging`)).json()) as any).sessions, []);
    assert.deepEqual(await (await fetch(`${without}/api/offers`)).json(), { scan: null });
    storeScan(db, { day: '2026-12-18' } as ScanResult, 1_797_580_000);
    const stored = (await (await fetch(`${without}/api/offers`)).json()) as any;
    assert.equal(stored.scan.at, 1_797_580_000);
    assert.equal(stored.scan.result.day, '2026-12-18');
  });

  it('sends the browser to SolarEdge and accepts only its own callback', async () => {
    const start = await fetch(`${withSolar}/solaredge/authorize`, { redirect: 'manual' });
    assert.equal(start.status, 302);
    const location = new URL(start.headers.get('location')!);
    assert.equal(location.origin + location.pathname, 'https://connect.solaredge.com/authorize');
    assert.equal(location.searchParams.get('client_id'), 'client');

    const forged = await fetch(`${withSolar}/solaredge/oauth/callback?code=x&site_id=42&external_id=forged`);
    assert.equal(forged.status, 400);
    assert.match(forged.headers.get('content-type')!, /text\/html/);
    assert.equal(tokenCalls, 0);

    const ext = location.searchParams.get('external_id');
    const ok = await fetch(`${withSolar}/solaredge/oauth/callback?code=x&site_id=42&external_id=${ext}`);
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /riuscita/);
    assert.equal(tokenCalls, 1);
  });

  it('escapes the error text in the result page', async () => {
    const r = await fetch(`${withSolar}/solaredge/oauth/callback?error=${encodeURIComponent('<script>')}`);
    const text = await r.text();
    assert.ok(!text.includes('<script>'));
    assert.match(text, /&#60;script&#62;/);
  });
});
