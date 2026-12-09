/**
 * `npm run solar:backfill -- 2026-11-13 2026-12-08`: fills the `solar` table for whole local days
 * (both included), one day per request, e.g. for the days before the SolarEdge link existed.
 *
 * Run it where the app runs, next to it: `docker exec pdc-monitor npm run solar:backfill -- FROM TO`.
 * It uses the access token the app obtained last and never refreshes it: the refresh token rotates,
 * so a refresh here would leave the app with a dead one. With less than 15 minutes of token left
 * it stops; run it again after the app's next update.
 */
import { localDate, localToUtc } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import type { Db } from '../store/db.ts';
import { fetchQuarters, SolarEdgeHttpError, type Tokens } from './client.ts';
import { recordSolarCall, solarCallsThisMonth, storeQuarters } from './sync.ts';

const CALLS_PER_DAY = 3;
/** The API allows 10 calls a minute: one every 7 s stays below. */
const CALL_SPACING_MS = 7000;
const TOKEN_MARGIN_SEC = 15 * 60;

export interface Day {
  date: string;
  from: UnixSeconds;
  to: UnixSeconds;
}

/** Local days from `first` to `last` (YYYY-MM-DD, included), midnight to midnight (23 or 25 h on clock changes). */
export function localDays(first: string, last: string, timeZone = 'Europe/Rome'): Day[] {
  const parse = (d: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!m) throw new Error(`Invalid date, expected YYYY-MM-DD: ${d}`);
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  };
  const days: Day[] = [];
  for (let d = parse(first); d <= parse(last); d = new Date(d.getTime() + 86_400_000)) {
    const next = new Date(d.getTime() + 86_400_000);
    days.push({
      date: d.toISOString().slice(0, 10),
      from: localToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 0, timeZone),
      to: localToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, timeZone),
    });
  }
  return days;
}

export interface BackfillDeps {
  db: Db;
  siteId: string;
  monthlyCalls: number;
  readTokens: () => Tokens | null;
  now: () => UnixSeconds;
  log: (line: string) => void;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface BackfillResult {
  days: number;
  quarters: number;
  /** Why it stopped early; undefined = all days done. */
  stopped?: string;
}

export async function backfillDays(days: readonly Day[], deps: BackfillDeps): Promise<BackfillResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const baseFetch = deps.fetchFn ?? fetch;
  let lastCall = 0;
  // Spaces the calls and retries once, a minute later, when the per-minute limit answers 429.
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    for (let attempt = 0; ; attempt++) {
      const wait = lastCall + CALL_SPACING_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastCall = Date.now();
      const response = await baseFetch(input, init);
      if (response.status !== 429 || attempt > 0) return response;
      await sleep(60_000);
    }
  }) as typeof fetch;

  const needed = days.length * CALLS_PER_DAY;
  const used = solarCallsThisMonth(deps.db, deps.now());
  if (used + needed > deps.monthlyCalls) {
    return { days: 0, quarters: 0, stopped: `servono ${needed} chiamate, questo mese ne restano ${deps.monthlyCalls - used}` };
  }

  let done = 0;
  let quarters = 0;
  for (const day of days) {
    const tokens = deps.readTokens();
    if (!tokens) return { days: done, quarters, stopped: 'SolarEdge non autorizzato' };
    if (tokens.expiresAt - TOKEN_MARGIN_SEC < deps.now()) {
      return { days: done, quarters, stopped: 'permesso dell\'app quasi scaduto: rilancia dopo il prossimo aggiornamento dell\'app' };
    }
    try {
      const rows = await fetchQuarters(
        { siteId: deps.siteId, accessToken: tokens.accessToken, from: day.from, to: Math.min(day.to, deps.now()) },
        () => recordSolarCall(deps.db, deps.now()),
        fetchFn,
      );
      // The answer may start with the quarter that contains `from`: keep only the quarters of the day.
      const inDay = rows.filter((r) => r.ts >= day.from && r.ts < day.to);
      storeQuarters(deps.db, inDay);
      done++;
      quarters += inDay.length;
      deps.log(`${day.date}: ${inDay.length} quarti d'ora`);
    } catch (err) {
      const status = err instanceof SolarEdgeHttpError ? ` (HTTP ${err.status})` : '';
      return { days: done, quarters, stopped: `${day.date}: ${(err as Error).message}${status}` };
    }
  }
  return { days: done, quarters };
}

// --- command line ----------------------------------------------------------------------------

if (import.meta.main) {
  const [{ loadConfig }, { openDb }, { TokenFile }] = await Promise.all([import('../config.ts'), import('../store/db.ts'), import('./client.ts')]);
  const [first, last] = process.argv.slice(2);
  if (!first || !last) {
    console.error('Usage: npm run solar:backfill -- YYYY-MM-DD YYYY-MM-DD');
    process.exit(1);
  }
  const config = loadConfig();
  if (!config.solarEdge) {
    console.error('SolarEdge is not configured (SOLAREDGE_CLIENT_ID, SOLAREDGE_CLIENT_SECRET, SOLAREDGE_SITE_ID)');
    process.exit(1);
  }
  const now = () => Math.floor(Date.now() / 1000);
  const today = localDate(now());
  if (last >= today) {
    console.error(`The last day must be before today (${today}): the app keeps today up to date`);
    process.exit(1);
  }
  const db = openDb(config.dbPath);
  const tokens = new TokenFile(config.solarEdge.tokenFile);
  const days = localDays(first, last);
  console.log(`${days.length} giorni, ${days.length * CALLS_PER_DAY} chiamate, circa ${Math.ceil((days.length * CALLS_PER_DAY * CALL_SPACING_MS) / 60_000)} minuti`);
  const result = await backfillDays(days, {
    db,
    siteId: config.solarEdge.siteId,
    monthlyCalls: config.solarEdge.monthlyCalls,
    readTokens: () => tokens.read(),
    now,
    log: (line) => console.log(line),
  });
  db.close();
  console.log(`Fatto: ${result.days} giorni, ${result.quarters} quarti d'ora.${result.stopped ? ` Interrotto: ${result.stopped}` : ''}`);
  process.exit(result.stopped ? 2 : 0);
}
