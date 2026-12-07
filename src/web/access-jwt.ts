import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto';

/**
 * Verifies the JWT that Cloudflare Access adds to every request it lets through
 * (`Cf-Access-Jwt-Assertion` header, also in the `CF_Authorization` cookie):
 * RS256 signature against the team's public keys, issuer, audience (the application's AUD tag)
 * and expiry. See https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
 */
export class AccessVerifier {
  private readonly issuer: string;
  private readonly aud: string;
  private readonly fetchFn: typeof fetch;
  private readonly nowSec: () => number;
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;

  /** Keys are refetched at most this often, also when a token names an unknown key. */
  static readonly MIN_REFRESH_SEC = 60;
  static readonly MAX_KEY_AGE_SEC = 3600;

  constructor(teamDomain: string, aud: string, fetchFn: typeof fetch = fetch, nowSec: () => number = () => Math.floor(Date.now() / 1000)) {
    this.issuer = `https://${teamDomain}`;
    this.aud = aud;
    this.fetchFn = fetchFn;
    this.nowSec = nowSec;
  }

  /** The verified identity (email or service token id), or `null` for any invalid token. */
  async verify(token: string): Promise<string | null> {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [h, p, s] = parts as [string, string, string];
    const header = parseJson(h);
    const payload = parseJson(p);
    if (!header || !payload || header['alg'] !== 'RS256' || typeof header['kid'] !== 'string') return null;

    const key = await this.key(header['kid']);
    if (!key || !verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) return null;

    const now = this.nowSec();
    const aud = payload['aud'];
    const audOk = Array.isArray(aud) ? aud.includes(this.aud) : aud === this.aud;
    if (payload['iss'] !== this.issuer || !audOk) return null;
    if (typeof payload['exp'] !== 'number' || payload['exp'] < now - 30) return null;
    if (typeof payload['nbf'] === 'number' && payload['nbf'] > now + 30) return null;
    const who = payload['email'] ?? payload['common_name'] ?? payload['sub'];
    return typeof who === 'string' && who !== '' ? who : null;
  }

  private async key(kid: string): Promise<KeyObject | undefined> {
    const age = this.nowSec() - this.fetchedAt;
    if ((!this.keys.has(kid) && age >= AccessVerifier.MIN_REFRESH_SEC) || age >= AccessVerifier.MAX_KEY_AGE_SEC) await this.refresh();
    return this.keys.get(kid);
  }

  private async refresh(): Promise<void> {
    this.fetchedAt = this.nowSec();
    try {
      const res = await this.fetchFn(`${this.issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return;
      const body = (await res.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
      const keys = new Map<string, KeyObject>();
      for (const jwk of body.keys ?? []) {
        if (typeof jwk.kid === 'string' && jwk.kty === 'RSA') keys.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
      }
      if (keys.size > 0) this.keys = keys;
    } catch {
      // Keep the previous keys; the request is refused if its key is not among them.
    }
  }
}

function parseJson(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The Access token of a request: header first, then the cookie. */
export function accessToken(headers: { [k: string]: string | string[] | undefined }): string | undefined {
  const header = headers['cf-access-jwt-assertion'];
  if (typeof header === 'string' && header !== '') return header;
  const cookie = headers['cookie'];
  if (typeof cookie !== 'string') return undefined;
  for (const part of cookie.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === 'CF_Authorization' && rest.length > 0) return rest.join('=');
  }
  return undefined;
}
