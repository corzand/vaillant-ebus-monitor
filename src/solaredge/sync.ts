import { randomUUID } from 'node:crypto';
import { localDate } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import type { Notifier } from '../notify/notifier.ts';
import { transaction, type Db } from '../store/db.ts';
import {
  authorizeUrl,
  fetchQuarters,
  MAX_QUARTER_WINDOW_SEC,
  requestTokens,
  SolarEdgeHttpError,
  type OAuthClient,
  type SolarQuarter,
  type TokenFile,
  type Tokens,
} from './client.ts';
import { correctGridWh, type GridCorrection } from './grid.ts';

export interface SolarEdgeConfig extends OAuthClient {
  siteId: string;
  /** Minimum time between two updates. */
  intervalSec: number;
  /** API calls allowed in a calendar month (the free developer plan has 2000 credits). */
  monthlyCalls: number;
  /** The grid meter reads wrong: its import and export are corrected when used (src/solaredge/grid.ts). */
  gridCorrection?: GridCorrection;
}

export interface SolarSyncDeps {
  db: Db;
  tokens: TokenFile;
  notifier: Notifier;
  log: Logger;
  config: SolarEdgeConfig;
  fetchFn?: typeof fetch;
}

export type SolarTickResult =
  | { action: 'unauthorized' }
  | { action: 'waiting' }
  | { action: 'over_budget'; calls: number }
  | { action: 'updated'; quarters: number; from: UnixSeconds; to: UnixSeconds }
  | { action: 'failed'; error: string };

/** Calls of one update: three series plus, at most, a token refresh. */
const CALLS_PER_UPDATE = 4;
/** Quarters already stored are read again for this long, until SolarEdge has their final value. */
const OVERLAP_SEC = 2 * 3600;
/** At most a week per update (the API limit), minus a quarter so that rounding `from` down stays inside it. */
const MAX_SPAN_SEC = MAX_QUARTER_WINDOW_SEC - 900;
const REFRESH_MARGIN_SEC = 300;
const PENDING_SEC = 15 * 60;
const QUARTER = 900;

const META_LAST_RUN = 'solaredge_last_run';
const META_LAST_TO = 'solaredge_last_to';
const META_AUTH_MAIL = 'solaredge_auth_mail_sent';
const metaCalls = (month: string) => `solaredge_calls_${month}`;
const metaBudgetMail = (month: string) => `solaredge_budget_mail_${month}`;

/**
 * Keeps the `solar` table up to date from the SolarEdge cloud: read only, no command ever goes to
 * the inverter. Runs at most every `intervalSec` and never at start-up, so restarts and deploys
 * do not spend credits. Quarters come in final some time after they end, so every update reads
 * the last two hours again; a stored value is never replaced by a missing one. An inverter that was
 * offline sends its hours late: an update starts from the first hole of the last week (a request
 * costs the same credits whatever it spans), until the hole is filled or a week old.
 */
export class SolarSync {
  private readonly d: SolarSyncDeps;
  private readonly fetchFn: typeof fetch;
  private readonly pending = new Map<string, UnixSeconds>();
  private running: Promise<SolarTickResult> | null = null;
  private lastError: string | null = null;

  constructor(deps: SolarSyncDeps) {
    this.d = deps;
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  /** Link that starts the user's consent; valid for 15 minutes. */
  startAuthorization(now: UnixSeconds): string {
    for (const [id, expires] of this.pending) if (expires < now) this.pending.delete(id);
    const externalId = randomUUID();
    this.pending.set(externalId, now + PENDING_SEC);
    return authorizeUrl(this.d.config.clientId, externalId);
  }

  /** The redirect after consent: checks it belongs to a link of ours and to our site, then stores the tokens. */
  async completeAuthorization(params: { code: string | null; siteId: string | null; externalId: string | null; error: string | null }, now: UnixSeconds): Promise<void> {
    if (params.error) throw new Error(`SolarEdge ha rifiutato l'autorizzazione: ${params.error}`);
    if (!params.code || !params.siteId || !params.externalId) throw new Error('Risposta di SolarEdge incompleta');
    const expires = this.pending.get(params.externalId);
    if (expires === undefined || expires < now) throw new Error('Link di autorizzazione sconosciuto o scaduto: riparti da /solaredge/authorize');
    if (params.siteId !== this.d.config.siteId) throw new Error(`Autorizzato l'impianto ${params.siteId}, ma è configurato ${this.d.config.siteId}`);
    this.pending.delete(params.externalId);
    this.countCall(now);
    const tokens = await requestTokens(this.d.config, { code: params.code }, now, this.fetchFn);
    this.d.tokens.write(tokens);
    this.setMeta(META_AUTH_MAIL, '');
    this.lastError = null;
    this.d.log('info', 'solaredge authorized', { siteId: params.siteId });
  }

  status(now: UnixSeconds) {
    const lastRun = Number(this.meta(META_LAST_RUN) ?? 0);
    return {
      authorized: this.d.tokens.read() !== null,
      lastUpdate: lastRun || null,
      lastError: this.lastError,
      callsThisMonth: solarCallsThisMonth(this.d.db, now),
      monthlyCalls: this.d.config.monthlyCalls,
      gridCorrection: this.d.config.gridCorrection ?? null,
    };
  }

  /** The grid meter's correction, if any. */
  get gridCorrection(): GridCorrection | undefined {
    return this.d.config.gridCorrection;
  }

  /** One update if it is due. `force` skips the interval (not the budget): used right after authorizing. */
  tick(now: UnixSeconds, force = false): Promise<SolarTickResult> {
    this.running ??= this.update(now, force).finally(() => (this.running = null));
    return this.running;
  }

  private async update(now: UnixSeconds, force: boolean): Promise<SolarTickResult> {
    const tokens = this.d.tokens.read();
    if (!tokens) {
      await this.askAuthorization('non è ancora stata autorizzata');
      return { action: 'unauthorized' };
    }
    const lastRun = Number(this.meta(META_LAST_RUN) ?? 0);
    // A little slack, so an hourly job with a 2-hour interval does not slip by one hour.
    if (!force && now - lastRun < this.d.config.intervalSec - 300) return { action: 'waiting' };

    const month = localDate(now).slice(0, 7);
    const calls = solarCallsThisMonth(this.d.db, now);
    if (calls + CALLS_PER_UPDATE > this.d.config.monthlyCalls) {
      await this.budgetMail(month, calls);
      return { action: 'over_budget', calls };
    }

    this.setMeta(META_LAST_RUN, String(now));
    const lastTo = Number(this.meta(META_LAST_TO) ?? 0);
    const recent = lastTo - OVERLAP_SEC;
    const start = Math.max(Math.min(recent, firstGap(this.d.db, now - MAX_SPAN_SEC, recent) ?? recent), now - MAX_SPAN_SEC);
    const to = Math.min(start + MAX_SPAN_SEC, now);
    const from = Math.floor(start / QUARTER) * QUARTER;
    try {
      const access = await this.accessToken(tokens, now);
      if (access === null) return { action: 'unauthorized' };
      const quarters = await fetchQuarters({ siteId: this.d.config.siteId, accessToken: access, from, to }, () => this.countCall(now), this.fetchFn);
      storeQuarters(this.d.db, quarters);
      this.setMeta(META_LAST_TO, String(to));
      this.lastError = null;
      return { action: 'updated', quarters: quarters.length, from, to };
    } catch (err) {
      if (err instanceof SolarEdgeHttpError && err.status === 401) {
        // The access token was refused before its expiry: refresh it next time.
        this.d.tokens.write({ ...tokens, expiresAt: 0 });
      }
      this.lastError = (err as Error).message;
      return { action: 'failed', error: this.lastError };
    }
  }

  /** A valid access token, refreshing it (and saving the rotated refresh token) when needed. */
  private async accessToken(tokens: Tokens, now: UnixSeconds): Promise<string | null> {
    if (tokens.accessToken && tokens.expiresAt - REFRESH_MARGIN_SEC > now) return tokens.accessToken;
    this.countCall(now);
    try {
      const fresh = await requestTokens(this.d.config, { refreshToken: tokens.refreshToken }, now, this.fetchFn);
      this.d.tokens.write(fresh);
      return fresh.accessToken;
    } catch (err) {
      if (err instanceof SolarEdgeHttpError && (err.status === 400 || err.status === 401)) {
        this.d.tokens.clear();
        await this.askAuthorization('ha perso l\'autorizzazione (il permesso è scaduto o è stato revocato)');
        return null;
      }
      throw err;
    }
  }

  /** One email until the next successful authorization. */
  private async askAuthorization(why: string): Promise<void> {
    if (this.meta(META_AUTH_MAIL)) return;
    this.setMeta(META_AUTH_MAIL, '1');
    this.d.log('warn', 'solaredge authorization required');
    await this.d.notifier.send(
      'fotovoltaico: serve l\'autorizzazione',
      `La lettura dei dati SolarEdge ${why}.\nApri la dashboard all'indirizzo /solaredge/authorize e consenti l'accesso all'impianto: i quarti d'ora mancanti (fino a una settimana per aggiornamento) vengono recuperati da soli.`,
    );
  }

  private async budgetMail(month: string, calls: number): Promise<void> {
    if (this.meta(metaBudgetMail(month))) return;
    this.setMeta(metaBudgetMail(month), '1');
    this.d.log('warn', 'solaredge monthly budget reached', { calls, monthlyCalls: this.d.config.monthlyCalls });
    await this.d.notifier.send(
      'fotovoltaico: tetto mensile di chiamate raggiunto',
      `Questo mese l'app ha fatto ${calls} chiamate all'API SolarEdge, il tetto impostato è ${this.d.config.monthlyCalls}.\nGli aggiornamenti riprendono il primo del mese e recuperano i dati mancanti.`,
    );
  }

  private countCall(now: UnixSeconds): void {
    recordSolarCall(this.d.db, now);
  }

  private meta(key: string): string | undefined {
    const row = this.d.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value || undefined;
  }

  private setMeta(key: string, value: string): void {
    this.d.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value);
  }
}

/** One more SolarEdge API call in the calendar month of `now` (shared by the app and the backfill). */
export function recordSolarCall(db: Db, now: UnixSeconds): void {
  db.prepare(`INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`).run(
    metaCalls(localDate(now).slice(0, 7)),
  );
}

/**
 * First quarter of [from, to) without a complete balance (production, grid and battery), or null. The
 * quarters before the oldest complete one are not a hole: the history simply starts there.
 */
export function firstGap(db: Db, from: UnixSeconds, to: UnixSeconds): UnixSeconds | null {
  const complete = 'pv_wh IS NOT NULL AND import_wh IS NOT NULL AND export_wh IS NOT NULL AND charge_wh IS NOT NULL AND discharge_wh IS NOT NULL';
  const first = (db.prepare(`SELECT MIN(ts) AS ts FROM solar WHERE ${complete}`).get() as { ts: number | null }).ts;
  if (first === null) return null;
  let expected = Math.max(first, Math.ceil(from / QUARTER) * QUARTER);
  for (const { ts } of db.prepare(`SELECT ts FROM solar WHERE ts >= ? AND ts < ? AND ${complete} ORDER BY ts`).all(expected, to) as { ts: number }[]) {
    if (ts !== expected) return expected;
    expected += QUARTER;
  }
  return expected + QUARTER <= to ? expected : null;
}

export function solarCallsThisMonth(db: Db, now: UnixSeconds): number {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(metaCalls(localDate(now).slice(0, 7))) as { value: string } | undefined;
  return Number(row?.value ?? 0);
}

/** Upsert of the quarters: a value already stored is kept when the new answer has none. */
export function storeQuarters(db: Db, quarters: readonly SolarQuarter[]): void {
  const upsert = db.prepare(`
    INSERT INTO solar (ts, pv_wh, import_wh, export_wh, charge_wh, discharge_wh, battery_wh, battery_soe)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (ts) DO UPDATE SET
      pv_wh = COALESCE(excluded.pv_wh, pv_wh),
      import_wh = COALESCE(excluded.import_wh, import_wh),
      export_wh = COALESCE(excluded.export_wh, export_wh),
      charge_wh = COALESCE(excluded.charge_wh, charge_wh),
      discharge_wh = COALESCE(excluded.discharge_wh, discharge_wh),
      battery_wh = COALESCE(excluded.battery_wh, battery_wh),
      battery_soe = COALESCE(excluded.battery_soe, battery_soe)`);
  transaction(db, () => {
    for (const q of quarters) upsert.run(q.ts, q.pvWh, q.importWh, q.exportWh, q.chargeWh, q.dischargeWh, q.batteryWh, q.batterySoe);
  });
}

export interface SolarRow extends SolarQuarter {
  /**
   * House consumption: production + import + discharge − export − charge. null when a term is missing.
   * With a grid correction, import and export (and so this) are the corrected values.
   */
  loadWh: number | null;
  /** Car charging recognised in the quarter (src/solaredge/charging.ts); null = none. */
  ev: { car: string; certainty: string; session: UnixSeconds; wh: number } | null;
}

export function solarRows(db: Db, from: UnixSeconds, to: UnixSeconds, correction?: GridCorrection): SolarRow[] {
  const rows = db
    .prepare(
      `SELECT s.ts, pv_wh, import_wh, export_wh, charge_wh, discharge_wh, battery_wh, battery_soe, e.car, e.certainty, e.session, e.wh
       FROM solar s LEFT JOIN ev_charging e ON e.ts = s.ts WHERE s.ts >= ? AND s.ts < ? ORDER BY s.ts`,
    )
    .all(from, to) as Record<string, number | string | null>[];
  return rows.map((r) => {
    const n = (key: string) => (r[key] as number | null) ?? null;
    const ts = r['ts'] as number;
    const q: SolarQuarter = {
      ts,
      pvWh: n('pv_wh'),
      importWh: correctGridWh(n('import_wh'), ts, correction),
      exportWh: correctGridWh(n('export_wh'), ts, correction),
      chargeWh: n('charge_wh'),
      dischargeWh: n('discharge_wh'),
      batteryWh: n('battery_wh'),
      batterySoe: n('battery_soe'),
    };
    const terms = [q.pvWh, q.importWh, q.dischargeWh, q.exportWh, q.chargeWh];
    const loadWh = terms.some((t) => t === null) ? null : q.pvWh! + q.importWh! + q.dischargeWh! - q.exportWh! - q.chargeWh!;
    const ev = r['car'] === null || r['car'] === undefined ? null : { car: r['car'] as string, certainty: r['certainty'] as string, session: r['session'] as number, wh: r['wh'] as number };
    return { ...q, loadWh, ev };
  });
}
