import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorizeUrl, isoSeconds, joinQuarters, requestTokens, SolarEdgeHttpError, TokenFile } from '../../src/solaredge/client.ts';

const T0 = '2026-12-09T15:15:00+01:00';
const T1 = '2026-12-09T15:30:00+01:00';
const ts0 = Date.parse(T0) / 1000;
const ts1 = Date.parse(T1) / 1000;
const series = (unit: string, a: number | null, b: number | null) => ({ unit, values: [{ timestamp: T0, value: a }, { timestamp: T1, value: b }] });

// Shapes of the real API answers (Dec 2026): one meter, two batteries, values made up.
const ENERGY = { unit: 'WH', resolution: 'QUARTER_HOUR', values: [{ timestamp: T0, value: null }, { timestamp: T1, value: 12 }] };
const METERS = { meters: { meter1: { importEnergy: series('WH', 2, 145), exportEnergy: series('WH', 2, 0), importPower: series('W', 0, 622) } } };
const STORAGE = {
  storage: {
    A: {
      chargeEnergy: series('WH', 0, 0),
      dischargeEnergy: series('WH', 44, 5),
      remainingEnergy: series('WH', 840, 800),
      stateOfEnergy: series('PERCENTAGE', 0.105, 0.1),
      chargePower: series('W', 0, null),
    },
    B: {
      chargeEnergy: series('WH', 0, 0),
      dischargeEnergy: series('WH', 0, 0),
      remainingEnergy: series('WH', 977, 977),
      stateOfEnergy: series('PERCENTAGE', 0.1, 0.1),
    },
  },
};

describe('SolarEdge answers', () => {
  it('joins production, grid and both batteries per quarter', () => {
    const rows = joinQuarters(ENERGY, METERS, STORAGE);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[1], {
      ts: ts1,
      pvWh: 12,
      importWh: 145,
      exportWh: 0,
      chargeWh: 0,
      dischargeWh: 5,
      batteryWh: 1777,
      batterySoe: 1777 / (800 / 0.1 + 977 / 0.1),
    });
    assert.equal(rows[0]!.pvWh, null, 'a missing production value stays missing');
    assert.equal(rows[0]!.dischargeWh, 44);
    assert.equal(rows[0]!.ts, ts0);
  });

  it('gives null when one battery misses a value, not half a sum', () => {
    const storage = structuredClone(STORAGE);
    storage.storage.B.dischargeEnergy.values[1]!.value = null;
    assert.equal(joinQuarters(ENERGY, METERS, storage)[1]!.dischargeWh, null);
  });

  it('copes with a site without meter or batteries', () => {
    const rows = joinQuarters(ENERGY, {}, { storage: {} });
    assert.equal(rows[1]!.pvWh, 12);
    assert.equal(rows[1]!.importWh, null);
    assert.equal(rows[1]!.batterySoe, null);
  });

  it('formats times without milliseconds', () => {
    assert.equal(isoSeconds(1_796_830_000), '2026-12-09T15:26:40Z');
  });

  it('builds the consent link', () => {
    assert.equal(authorizeUrl('id 1', 'ext'), 'https://connect.solaredge.com/authorize?client_id=id%201&external_id=ext');
  });
});

describe('SolarEdge tokens', () => {
  it('sends the grant as JSON with the client credentials', async () => {
    let sent: any;
    const fake = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(init.body as string);
      return Response.json({ access_token: 'a', refresh_token: 'r2', expires_in: 7200, token_type: 'Bearer' });
    }) as typeof fetch;
    const tokens = await requestTokens({ clientId: 'c', clientSecret: 's' }, { refreshToken: 'r1' }, 1000, fake);
    assert.deepEqual(sent, { grant_type: 'refresh_token', refresh_token: 'r1', client_id: 'c', client_secret: 's' });
    assert.deepEqual(tokens, { accessToken: 'a', refreshToken: 'r2', expiresAt: 8200 });
  });

  it('reports the HTTP status of a refused grant', async () => {
    const fake = (async () => new Response('no', { status: 400 })) as unknown as typeof fetch;
    await assert.rejects(requestTokens({ clientId: 'c', clientSecret: 's' }, { code: 'x' }, 0, fake), (e) => e instanceof SolarEdgeHttpError && e.status === 400);
  });

  it('keeps the tokens in a file readable only by the owner', () => {
    const file = new TokenFile(join(mkdtempSync(join(tmpdir(), 'pdc-se-')), 'token.json'));
    assert.equal(file.read(), null);
    file.write({ accessToken: 'a', refreshToken: 'r', expiresAt: 5 });
    assert.deepEqual(file.read(), { accessToken: 'a', refreshToken: 'r', expiresAt: 5 });
    if (process.platform !== 'win32') assert.equal(statSync((file as any).path).mode & 0o777, 0o600);
    file.clear();
    assert.equal(file.read(), null);
  });
});
