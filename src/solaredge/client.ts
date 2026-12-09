import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { UnixSeconds } from '../analytics/types.ts';

/**
 * SolarEdge Monitoring API V2, read only: site-access OAuth and the quarter-hour series of
 * production, grid meter and batteries. Endpoints as verified on a real site on 9 Dec 2026.
 */
export const AUTHORIZE_URL = 'https://connect.solaredge.com/authorize';
export const TOKEN_URL = 'https://monitoringapi.solaredge.com/v2/oauth2/token';
export const API_URL = 'https://monitoringapi.solaredge.com/v2/sites/';

const QUARTER = 900;
/** Longest span of one quarter-hour request: "resolution=QUARTER_HOUR supports a maximum window of 1 week" (HTTP 400 beyond). */
export const MAX_QUARTER_WINDOW_SEC = 7 * 86_400;
const TIMEOUT_MS = 20_000;

type Fetch = typeof fetch;

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  /** Unix seconds; 0 = unknown, refresh before use. */
  expiresAt: UnixSeconds;
}

/** One quarter hour starting at `ts`: energies in Wh, battery state at the quarter. null = not reported. */
export interface SolarQuarter {
  ts: UnixSeconds;
  pvWh: number | null;
  importWh: number | null;
  exportWh: number | null;
  chargeWh: number | null;
  dischargeWh: number | null;
  /** Energy left in all batteries together. */
  batteryWh: number | null;
  /** Combined state of energy, 0–1 (remaining over capacity of all batteries). */
  batterySoe: number | null;
}

export class SolarEdgeHttpError extends Error {
  readonly status: number;
  constructor(what: string, status: number) {
    super(`SolarEdge ${what}: HTTP ${status}`);
    this.status = status;
  }
}

export function authorizeUrl(clientId: string, externalId: string): string {
  return `${AUTHORIZE_URL}?client_id=${encodeURIComponent(clientId)}&external_id=${encodeURIComponent(externalId)}`;
}

/**
 * Token request: `authorization_code` after the user's consent, `refresh_token` afterwards.
 * The refresh token rotates: the one used here stops working, so the result must be saved at once.
 */
export async function requestTokens(
  client: OAuthClient,
  grant: { code: string } | { refreshToken: string },
  now: UnixSeconds,
  fetchFn: Fetch = fetch,
): Promise<Tokens> {
  const payload =
    'code' in grant
      ? { grant_type: 'authorization_code', code: grant.code }
      : { grant_type: 'refresh_token', refresh_token: grant.refreshToken };
  const response = await fetchFn(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ ...payload, client_id: client.clientId, client_secret: client.clientSecret }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new SolarEdgeHttpError('token', response.status);
  const body = (await response.json()) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown };
  if (typeof body.access_token !== 'string' || body.access_token === '' || typeof body.refresh_token !== 'string' || body.refresh_token === '') {
    throw new Error('SolarEdge token: incomplete answer');
  }
  const expiresIn = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600;
  return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt: now + expiresIn };
}

/** ISO time without milliseconds, as the API expects for `from` and `to`. */
export function isoSeconds(ts: UnixSeconds): string {
  return new Date(ts * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

type Point = { timestamp?: unknown; value?: unknown };
type Measure = { values?: unknown };

/** Quarter start → value, from a `values` list. Points without a number are skipped. */
function points(measure: unknown): Map<UnixSeconds, number | null> {
  const result = new Map<UnixSeconds, number | null>();
  const values = (measure as Measure | null)?.values;
  if (!Array.isArray(values)) return result;
  for (const p of values as Point[]) {
    if (typeof p?.timestamp !== 'string') continue;
    const ms = Date.parse(p.timestamp);
    if (!Number.isFinite(ms)) continue;
    const ts = Math.floor(ms / 1000 / QUARTER) * QUARTER;
    result.set(ts, typeof p.value === 'number' && Number.isFinite(p.value) ? p.value : null);
  }
  return result;
}

/** Sums one field over several devices; null as soon as one device has no value for the quarter. */
function sumDevices(devices: Map<UnixSeconds, number | null>[], ts: UnixSeconds): number | null {
  if (devices.length === 0) return null;
  let total = 0;
  for (const d of devices) {
    const v = d.get(ts);
    if (v === undefined || v === null) return null;
    total += v;
  }
  return total;
}

/**
 * Joins the answers of `/energy` (production, Wh per quarter), `/meters/telemetry` and
 * `/storage/telemetry` into one row per quarter. Several meters or batteries are summed
 * (a site normally has one grid meter; several batteries are common).
 */
export function joinQuarters(energy: unknown, meters: unknown, storage: unknown): SolarQuarter[] {
  const pv = points(energy);
  const meterList = Object.values(((meters as { meters?: unknown } | null)?.meters ?? {}) as Record<string, Record<string, unknown>>);
  const batteryList = Object.values(((storage as { storage?: unknown } | null)?.storage ?? {}) as Record<string, Record<string, unknown>>);
  const field = (list: Record<string, unknown>[], name: string) => list.map((d) => points(d?.[name]));

  const imports = field(meterList, 'importEnergy');
  const exports = field(meterList, 'exportEnergy');
  const charges = field(batteryList, 'chargeEnergy');
  const discharges = field(batteryList, 'dischargeEnergy');
  const remaining = field(batteryList, 'remainingEnergy');
  const soe = field(batteryList, 'stateOfEnergy');

  const all = new Set<UnixSeconds>(pv.keys());
  for (const list of [imports, exports, charges, discharges, remaining]) for (const m of list) for (const ts of m.keys()) all.add(ts);

  return [...all]
    .sort((a, b) => a - b)
    .map((ts) => ({
      ts,
      pvWh: pv.get(ts) ?? null,
      importWh: sumDevices(imports, ts),
      exportWh: sumDevices(exports, ts),
      chargeWh: sumDevices(charges, ts),
      dischargeWh: sumDevices(discharges, ts),
      batteryWh: sumDevices(remaining, ts),
      batterySoe: combinedSoe(remaining, soe, ts),
    }));
}

/** Remaining energy over total capacity; each battery's capacity is its remaining energy over its own state. */
function combinedSoe(remaining: Map<UnixSeconds, number | null>[], soe: Map<UnixSeconds, number | null>[], ts: UnixSeconds): number | null {
  if (remaining.length === 0) return null;
  let left = 0;
  let capacity = 0;
  for (let i = 0; i < remaining.length; i++) {
    const r = remaining[i]!.get(ts);
    const s = soe[i]?.get(ts);
    if (r === undefined || r === null || s === undefined || s === null || s <= 0) return null;
    left += r;
    capacity += r / s;
  }
  return capacity > 0 ? left / capacity : null;
}

export interface SeriesRequest {
  siteId: string;
  accessToken: string;
  from: UnixSeconds;
  to: UnixSeconds;
}

/** The three calls of one update (each one costs a credit of the developer plan). */
export async function fetchQuarters(req: SeriesRequest, onCall: () => void, fetchFn: Fetch = fetch): Promise<SolarQuarter[]> {
  const range = `from=${isoSeconds(req.from)}&to=${isoSeconds(req.to)}&resolution=QUARTER_HOUR`;
  const get = async (path: string, query: string) => {
    onCall();
    const response = await fetchFn(`${API_URL}${encodeURIComponent(req.siteId)}/${path}?${query}`, {
      headers: { authorization: `Bearer ${req.accessToken}`, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new SolarEdgeHttpError(path, response.status);
    return response.json();
  };
  const energy = await get('energy', `${range}&unit=WH`);
  const meters = await get('meters/telemetry', range);
  const storage = await get('storage/telemetry', range);
  return joinQuarters(energy, meters, storage);
}

/**
 * Tokens in a file of their own (mode 600), next to the database but outside it: Litestream
 * replicates only the database, so the tokens never leave the Pi. Lost tokens only mean
 * authorizing again from the dashboard.
 */
export class TokenFile {
  private readonly path: string;
  constructor(path: string) {
    this.path = path;
  }

  read(): Tokens | null {
    if (!existsSync(this.path)) return null;
    try {
      const t = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<Tokens>;
      if (typeof t.refreshToken !== 'string' || t.refreshToken === '') return null;
      return {
        accessToken: typeof t.accessToken === 'string' ? t.accessToken : '',
        refreshToken: t.refreshToken,
        expiresAt: typeof t.expiresAt === 'number' ? t.expiresAt : 0,
      };
    } catch {
      return null;
    }
  }

  /** Written to a temporary file and renamed, so a crash never leaves half a token. */
  write(tokens: Tokens): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(tokens), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.path);
  }

  clear(): void {
    rmSync(this.path, { force: true });
  }
}
