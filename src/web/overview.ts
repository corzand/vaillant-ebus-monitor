import type { Health } from '../acquisition/acquisition.ts';
import { houseBars, houseTotals, type HouseQuarter } from '../analytics/house.ts';
import { HOME_TIME_ZONE, localDate, localToUtc } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { lastScan } from '../offers/scan.ts';
import { buildToday } from '../report/today.ts';
import type { Db } from '../store/db.ts';
import { listEvents, type StoredEvent } from '../store/queries.ts';
import { DHW_DEVICE, plugRows, RADIATOR_DEVICE, type PlugDevice, type PlugStatus } from '../tuya/reader.ts';
import { summarizeDhw, summarizeRadiator } from '../tuya/summary.ts';
import { houseQuarters, type EnergyDeps } from './energy.ts';

/**
 * `GET /api/overview`: what the dashboard's first page shows, in one answer. Whether everything is
 * in order, the heat pump, water heater and electric radiator right now, today against yesterday at the same
 * time, the house over the last 24 hours, the latest offers scan and the latest events.
 */

/** SolarEdge data older than this is a problem (they normally arrive about 2 hours late). */
export const SOLAR_STALE_SEC = 6 * 3600;
/** A plug read every minute that has not answered for this long is a problem. */
export const PLUG_SILENT_SEC = 15 * 60;
/** Anomalies that ended within this window are shown. */
export const ANOMALY_WINDOW_SEC = 24 * 3600;
/** Events of the "latest events" list: what a person did or should know, not routine (cycles, deploys). */
export const OVERVIEW_EVENT_KINDS = [
  'setting_change',
  'bus_down',
  'note',
  'anomaly',
  'clock_set',
  'restart_test',
  'restart_test_done',
  'low_regime',
  'modulation_test',
  'recirc_long',
  'dhw_outlet',
] as const;

export type Problem =
  | { kind: 'bus_down'; lastSuccessAgeSec: number | null }
  | { kind: 'stale'; lastSuccessAgeSec: number | null }
  | { kind: 'clock' }
  | { kind: 'flush'; error: string }
  | { kind: 'anomaly'; anomaly: string; count: number; lastTs: UnixSeconds }
  | { kind: 'solar_unauthorized' }
  | { kind: 'solar_stale'; lastQuarterTs: UnixSeconds | null }
  | { kind: 'plug'; device: PlugDevice; lastReadingTs: UnixSeconds | null };

/** The house over a part of a day: what the "Oggi" tiles compare. */
export interface HouseDay {
  /** Quarters with a complete balance. */
  quarters: number;
  houseKwh: number;
  pvKwh: number;
  importKwh: number;
  exportKwh: number;
  carsKwh: number;
  /** Cost of the grid import, VAT and fixed charges included; null without a tariff. */
  eur: number | null;
}

export interface OverviewDeps {
  db: Db;
  health: Health;
  /** Latest process reading (bus), with its time; null before the first. */
  process: { ts: UnixSeconds | null; values: Record<string, number | null> } | null;
  /** Process rows not yet written to the database. */
  pending: readonly { ts: UnixSeconds; values: Record<string, number | null> }[];
  /** SolarEdge with its state; null = not configured. */
  solar: { energy: EnergyDeps; authorized: boolean } | null;
  cars: readonly string[];
  /** States of the plugs that are configured. */
  plugs: { [D in PlugDevice]?: PlugStatus };
}

const midnightOf = (ts: UnixSeconds): UnixSeconds => {
  const [y, m, d] = localDate(ts, HOME_TIME_ZONE).split('-').map(Number) as [number, number, number];
  return localToUtc(y, m, d, 0, HOME_TIME_ZONE);
};

function houseDay(quarters: readonly HouseQuarter[], cars: readonly string[], from: UnixSeconds, to: UnixSeconds): HouseDay {
  const inSpan = quarters.filter((q) => q.ts >= from && q.ts < to);
  const t = houseTotals(inSpan, cars, from);
  const eur = t.eur ? t.eur.heating + t.eur.hotWater + t.eur.radiator + t.eur.rest + Object.values(t.eur.cars).reduce((a, v) => a + v, 0) : null;
  return {
    quarters: t.complete,
    houseKwh: t.houseKwh,
    pvKwh: t.pvKwh,
    importKwh: t.importKwh,
    exportKwh: t.exportKwh,
    carsKwh: Object.values(t.cars).reduce((a, c) => a + c.kwh, 0),
    eur,
  };
}

export function overviewAnswer(d: OverviewDeps, now: UnixSeconds) {
  const today = midnightOf(now);
  const yesterday = midnightOf(today - 1);
  // "Yesterday at the same time": as long after yesterday's midnight as now is after today's.
  const sameTimeYesterday = (ts: UnixSeconds) => yesterday + (ts - today);
  const problems: Problem[] = [];

  // --- bus and storage -----------------------------------------------------------------------
  const h = d.health;
  if (h.busDown) problems.push({ kind: 'bus_down', lastSuccessAgeSec: h.lastSuccessAgeSec });
  else if (!h.ok && h.lastFlushError === null) problems.push({ kind: 'stale', lastSuccessAgeSec: h.lastSuccessAgeSec });
  if (!h.clockSynced) problems.push({ kind: 'clock' });
  if (h.lastFlushError !== null) problems.push({ kind: 'flush', error: h.lastFlushError });

  // --- anomalies of the last 24 hours, one line per kind ---------------------------------------
  const anomalies = new Map<string, { count: number; lastTs: UnixSeconds }>();
  for (const e of listEvents(d.db, now - 30 * 86_400, now + 60, ['anomaly'])) {
    const end = e.tsEnd ?? e.ts;
    if (end < now - ANOMALY_WINDOW_SEC) continue;
    const kind = String((e.data as { kind?: unknown } | null)?.kind ?? 'unknown');
    const seen = anomalies.get(kind) ?? { count: 0, lastTs: end };
    anomalies.set(kind, { count: seen.count + 1, lastTs: Math.max(seen.lastTs, end) });
  }
  for (const [anomaly, a] of anomalies) problems.push({ kind: 'anomaly', anomaly, ...a });

  // --- heat pump: today and yesterday at the same time (the estimate of src/report/today.ts) ----
  const heatToday = buildToday(d.db, d.pending, now);
  const heatYesterday = buildToday(d.db, [], sameTimeYesterday(now));

  // --- water heater and electric radiator ------------------------------------------------------
  // The reader's state starts empty at each start of the app: until its first reading, the last one
  // stored stands in (a restart is not a silent plug).
  const lastReading = (device: PlugDevice, status: PlugStatus): { ts: UnixSeconds | null; powerW: number | null } => {
    if (status.lastReadingTs !== null) return { ts: status.lastReadingTs, powerW: status.lastReading?.powerW ?? null };
    const row = d.db.prepare('SELECT ts, power_w AS powerW FROM plug WHERE device = ? ORDER BY ts DESC LIMIT 1').get(device) as { ts: number; powerW: number } | undefined;
    return { ts: row?.ts ?? null, powerW: row?.powerW ?? null };
  };
  let dhw = null;
  let radiator = null;
  for (const device of ['dhw', 'recirc', 'radiator'] as const) {
    const status = d.plugs[device];
    if (!status) continue;
    const last = lastReading(device, status);
    if (last.ts === null || now - last.ts > PLUG_SILENT_SEC) problems.push({ kind: 'plug', device, lastReadingTs: last.ts });
    if (device === DHW_DEVICE) {
      const rows = plugRows(d.db, DHW_DEVICE, yesterday, now + 1);
      dhw = {
        powerW: last.ts !== null && now - last.ts <= PLUG_SILENT_SEC ? last.powerW : null,
        lastReadingTs: last.ts,
        todayKwh: summarizeDhw(rows, today, now).kwh,
        yesterdayKwh: summarizeDhw(rows, yesterday, sameTimeYesterday(now)).kwh,
      };
    }
    if (device === RADIATOR_DEVICE) {
      const rows = plugRows(d.db, RADIATOR_DEVICE, yesterday, now + 1);
      const before = summarizeRadiator(rows, yesterday, sameTimeYesterday(now));
      radiator = {
        powerW: last.ts !== null && now - last.ts <= PLUG_SILENT_SEC ? last.powerW : null,
        /** The Shelly's relay; null until the app has read it. */
        on: status.lastReading?.on ?? null,
        lastReadingTs: last.ts,
        todayKwh: summarizeRadiator(rows, today, now).kwh,
        /** null on a day without readings (before the Shelly was added), not zero. */
        yesterdayKwh: before.coverage > 0 ? before.kwh : null,
      };
    }
  }

  // --- the house (SolarEdge, about 2 hours late): today up to the last quarter, the last 24 h ---
  let house = null;
  let last24h = null;
  if (d.solar) {
    if (!d.solar.authorized) problems.push({ kind: 'solar_unauthorized' });
    const from = Math.min(yesterday, now - 24 * 3600);
    const { quarters } = houseQuarters(d.solar.energy, from, now + 1);
    const complete = quarters.filter((q) => q.loadWh !== null);
    const last = complete.at(-1) ?? null;
    const lastQuarterTs = last?.ts ?? (d.db.prepare('SELECT max(ts) AS ts FROM solar').get() as { ts: number | null }).ts;
    if (d.solar.authorized && (lastQuarterTs === null || now - (lastQuarterTs + 900) > SOLAR_STALE_SEC)) problems.push({ kind: 'solar_stale', lastQuarterTs });

    // Today up to the end of its last complete quarter; yesterday up to the same time.
    const until = last && last.ts >= today ? last.ts + 900 : null;
    house = {
      until,
      today: until === null ? null : houseDay(quarters, d.cars, today, until),
      yesterday: until === null ? null : houseDay(quarters, d.cars, yesterday, sameTimeYesterday(until)),
    };
    const dayAgo = Math.floor((now - 24 * 3600) / 3600) * 3600;
    last24h = { bars: houseBars(quarters.filter((q) => q.ts >= dayAgo), 'hour', d.cars) };
  }

  // --- latest offers scan, in short ------------------------------------------------------------
  const scan = lastScan(d.db);
  const best = scan?.result.best[0];
  const offers = scan && {
    at: scan.at,
    currentEur: scan.result.current.total,
    compared: scan.result.counts.compared,
    best: best ? { name: best.name, site: best.site, eur: best.cost.total, diff: best.diff, pct: best.pct, withdrawalCharges: best.withdrawalCharges !== null } : null,
  };

  const events: StoredEvent[] = listEvents(d.db, now - 30 * 86_400, now + 60, OVERVIEW_EVENT_KINDS).slice(0, 3);

  return {
    now,
    today,
    health: h,
    problems,
    process: d.process,
    heatPump: {
      today: heatToday,
      yesterday: { electricKwh: heatYesterday.electricKwh, compressorKwh: heatYesterday.compressorKwh, coverage: heatYesterday.coverage },
    },
    dhw,
    radiator,
    cars: d.cars,
    waterHeater: Boolean(d.plugs.dhw),
    house,
    last24h,
    offers,
    events,
  };
}

export type OverviewAnswer = ReturnType<typeof overviewAnswer>;
