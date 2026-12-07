import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { accessToken, AccessVerifier } from '../../src/web/access-jwt.ts';

const TEAM = 'example.cloudflareaccess.com';
const AUD = 'aud-of-the-dashboard';
const NOW = 1_800_000_000;

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const good = pair();
const other = pair();

function jwt(payload: Record<string, unknown>, key: KeyObject = good.privateKey, kid = 'k1', alg = 'RS256'): string {
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data = `${enc({ alg, kid, typ: 'JWT' })}.${enc(payload)}`;
  return `${data}.${sign('RSA-SHA256', Buffer.from(data), key).toString('base64url')}`;
}

const claims = (extra: Record<string, unknown> = {}) => ({ iss: `https://${TEAM}`, aud: [AUD], email: 'me@example.com', exp: NOW + 3600, iat: NOW, ...extra });

/** Serves the team's keys like https://<team>/cdn-cgi/access/certs and counts the requests. */
function certs(keys: { kid: string; key: KeyObject }[] = [{ kid: 'k1', key: good.publicKey }]) {
  const calls: string[] = [];
  const fetchFn = (async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ keys: keys.map((k) => ({ ...k.key.export({ format: 'jwk' }), kid: k.kid })) }));
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

describe('AccessVerifier', () => {
  it('accepts a token signed by the team, for this application, not expired', async () => {
    const { fetchFn, calls } = certs();
    const v = new AccessVerifier(TEAM, AUD, fetchFn, () => NOW);
    assert.equal(await v.verify(jwt(claims())), 'me@example.com');
    assert.equal(await v.verify(jwt(claims({ aud: AUD }))), 'me@example.com'); // aud as a string
    assert.deepEqual(calls, [`https://${TEAM}/cdn-cgi/access/certs`]); // keys cached
  });

  it('accepts a service token (no email, common_name instead)', async () => {
    const v = new AccessVerifier(TEAM, AUD, certs().fetchFn, () => NOW);
    assert.equal(await v.verify(jwt(claims({ email: undefined, common_name: 'abc.access' }))), 'abc.access');
  });

  it('refuses wrong audience, issuer, expired tokens, other signers and other algorithms', async () => {
    const v = new AccessVerifier(TEAM, AUD, certs().fetchFn, () => NOW);
    assert.equal(await v.verify(jwt(claims({ aud: ['another-app'] }))), null);
    assert.equal(await v.verify(jwt(claims({ iss: 'https://evil.cloudflareaccess.com' }))), null);
    assert.equal(await v.verify(jwt(claims({ exp: NOW - 120 }))), null);
    assert.equal(await v.verify(jwt(claims(), other.privateKey)), null);
    assert.equal(await v.verify(jwt(claims(), good.privateKey, 'k1', 'HS256')), null);
    assert.equal(await v.verify('not.a.jwt'), null);
    assert.equal(await v.verify(''), null);
  });

  it('refetches the keys for an unknown key id, at most once a minute', async () => {
    const { fetchFn, calls } = certs();
    let now = NOW;
    const v = new AccessVerifier(TEAM, AUD, fetchFn, () => now);
    assert.equal(await v.verify(jwt(claims(), good.privateKey, 'unknown')), null);
    assert.equal(await v.verify(jwt(claims(), good.privateKey, 'unknown')), null);
    assert.equal(calls.length, 1);
    now += 61;
    await v.verify(jwt(claims({ exp: now + 3600 }), good.privateKey, 'unknown'));
    assert.equal(calls.length, 2);
  });

  it('refuses everything while the keys cannot be fetched', async () => {
    const failing = (async () => new Response('', { status: 500 })) as unknown as typeof fetch;
    const v = new AccessVerifier(TEAM, AUD, failing, () => NOW);
    assert.equal(await v.verify(jwt(claims())), null);
  });
});

describe('accessToken', () => {
  it('reads the header first, then the CF_Authorization cookie', () => {
    assert.equal(accessToken({ 'cf-access-jwt-assertion': 'h.h.h', cookie: 'CF_Authorization=c.c.c' }), 'h.h.h');
    assert.equal(accessToken({ cookie: 'a=1; CF_Authorization=c.c.c; b=2' }), 'c.c.c');
    assert.equal(accessToken({ cookie: 'a=1' }), undefined);
    assert.equal(accessToken({}), undefined);
  });
});
