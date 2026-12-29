/**
 * The `ev_charging` table: the electric-car charging recognised in the house consumption
 * (src/analytics/ev-charging.ts), one row per quarter with the car and its energy. The house is
 * taken from the photovoltaic quarters, minus the heating heat pump read on the bus, the water
 * heater and the electric radiator read from their plugs, where those readings exist.
 *
 * After each SolarEdge update the last days are recognised again (quarters come in final some time
 * later, and a charge in progress grows); the whole history is recognised again when the rules or
 * the settings change, or when older quarters arrive (a backfill).
 */
import { detectCharging, QUARTER, type Certainty, type ChargingConfig, type HouseQuarter } from '../analytics/ev-charging.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { transaction, type Db } from '../store/db.ts';
import { DHW_DEVICE, RADIATOR_DEVICE, type PlugDevice } from '../tuya/reader.ts';
import { correctGridWh, type GridCorrection } from './grid.ts';

/** Bump when the recognition changes: the history is then recognised again at the next update. */
export const CHARGING_RULES_VERSION = 2;
/** Rewritten at each update: as far back as an update can fill a hole (src/solaredge/sync.ts). */
const RECENT_SEC = 7 * 86_400;
/** Read before the rewritten part, so that runs and their background are seen whole. */
const CONTEXT_SEC = 86_400;
const META_FINGERPRINT = 'ev_charging_fingerprint';
const META_FIRST = 'ev_charging_first_quarter';

export interface ChargingRow {
  ts: UnixSeconds;
  /** Start of the session the quarter belongs to. */
  session: UnixSeconds;
  car: string;
  certainty: Certainty;
  wh: number;
}

export interface ChargingUpdate {
  full: boolean;
  from: UnixSeconds;
  sessions: number;
  written: number;
  deleted: number;
}

/** After older quarters arrive (a backfill): the next update recognises the whole history again. */
export function requestFullRecognition(db: Db): void {
  db.prepare('DELETE FROM meta WHERE key = ?').run(META_FINGERPRINT);
}

/** Average of each quarter of a per-minute column, as a map quarter → value. */
function quarterAverages(db: Db, sql: string, params: (string | number)[]): Map<UnixSeconds, number> {
  const rows = db.prepare(sql).all(...params) as { q: number; v: number }[];
  return new Map(rows.map((r) => [r.q, r.v]));
}

function hasColumn(db: Db, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
}

/**
 * The house without the measured loads, kW per quarter, over the quarters with a complete balance.
 * The heat pump's minute readings are averaged on the quarter (its hourly average once the minutes
 * have been deleted); the plugs of the water heater and of the electric radiator likewise.
 */
export function houseQuarters(db: Db, from: UnixSeconds, to: UnixSeconds, correction?: GridCorrection): HouseQuarter[] {
  const solar = (
    db
      .prepare(
        `SELECT ts, pv_wh, import_wh, export_wh, charge_wh, discharge_wh FROM solar
         WHERE ts >= ? AND ts < ? AND pv_wh IS NOT NULL AND import_wh IS NOT NULL AND export_wh IS NOT NULL
           AND charge_wh IS NOT NULL AND discharge_wh IS NOT NULL ORDER BY ts`,
      )
      .all(from, to) as { ts: number; pv_wh: number; import_wh: number; export_wh: number; charge_wh: number; discharge_wh: number }[]
  ).map((r) => ({
    ts: r.ts,
    wh: r.pv_wh + correctGridWh(r.import_wh, r.ts, correction)! + r.discharge_wh - correctGridWh(r.export_wh, r.ts, correction)! - r.charge_wh,
  }));
  if (solar.length === 0) return [];
  const heatPump = hasColumn(db, 'process', 'electricPower')
    ? quarterAverages(db, `SELECT (ts / ${QUARTER}) * ${QUARTER} AS q, AVG("electricPower") AS v FROM process WHERE ts >= ? AND ts < ? AND "electricPower" IS NOT NULL GROUP BY q`, [from, to])
    : new Map<UnixSeconds, number>();
  const heatPumpHourly = quarterAverages(db, `SELECT hour AS q, avg AS v FROM hourly WHERE metric = 'electricPower' AND hour >= ? AND hour < ?`, [from - 3600, to]);
  const plug = (device: PlugDevice) =>
    quarterAverages(db, `SELECT (ts / ${QUARTER}) * ${QUARTER} AS q, AVG(power_w) / 1000.0 AS v FROM plug WHERE device = ? AND ts >= ? AND ts < ? GROUP BY q`, [device, from, to]);
  const waterHeater = plug(DHW_DEVICE);
  const radiator = plug(RADIATOR_DEVICE);
  return solar.map(({ ts, wh }) => {
    const hp = heatPump.get(ts) ?? heatPumpHourly.get(Math.floor(ts / 3600) * 3600) ?? 0;
    return { ts, kw: (wh * 4) / 1000 - hp - (waterHeater.get(ts) ?? 0) - (radiator.get(ts) ?? 0) };
  });
}

export class ChargingTagger {
  private readonly db: Db;
  private readonly config: ChargingConfig;
  private readonly correction: GridCorrection | undefined;

  constructor(db: Db, config: ChargingConfig, correction?: GridCorrection) {
    this.db = db;
    this.config = config;
    this.correction = correction;
  }

  /** Recognises again the last days, or the whole history when needed. null without photovoltaic quarters. */
  update(): ChargingUpdate | null {
    const range = this.db.prepare('SELECT MIN(ts) AS first, MAX(ts) AS last FROM solar').get() as { first: number | null; last: number | null };
    if (range.first === null || range.last === null) return null;
    const fingerprint = JSON.stringify({ v: CHARGING_RULES_VERSION, cars: this.config.cars, bands: this.config.bands ?? null, grid: this.correction ?? null });
    const full = this.meta(META_FINGERPRINT) !== fingerprint || Number(this.meta(META_FIRST) ?? Infinity) > range.first;
    // the first quarter is remembered too: older quarters (a backfill) mean recognising everything again
    const from = full ? range.first : range.last - RECENT_SEC;
    const sessions = detectCharging(houseQuarters(this.db, from - CONTEXT_SEC, range.last + QUARTER, this.correction), this.config);
    const rows: ChargingRow[] = sessions.flatMap((s) =>
      s.quarters.filter((q) => q.ts >= from).map((q) => ({ ts: q.ts, session: s.start, car: s.car, certainty: s.certainty, wh: (q.kw * 1000) / 4 })),
    );
    const { written, deleted } = this.replace(from, rows);
    if (full) {
      this.setMeta(META_FINGERPRINT, fingerprint);
      this.setMeta(META_FIRST, String(range.first));
    }
    return { full, from, sessions: sessions.filter((s) => s.end > from).length, written, deleted };
  }

  /** Replaces the rows from `from` on, writing only what changed (the microSD wears with each write). */
  private replace(from: UnixSeconds, rows: readonly ChargingRow[]): { written: number; deleted: number } {
    const stored = new Map(
      (this.db.prepare('SELECT ts, session, car, certainty, wh FROM ev_charging WHERE ts >= ?').all(from) as unknown as ChargingRow[]).map((r) => [r.ts, r]),
    );
    const fresh = new Map(rows.map((r) => [r.ts, r]));
    const upsert = this.db.prepare(
      `INSERT INTO ev_charging (ts, session, car, certainty, wh) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (ts) DO UPDATE SET session = excluded.session, car = excluded.car, certainty = excluded.certainty, wh = excluded.wh`,
    );
    const remove = this.db.prepare('DELETE FROM ev_charging WHERE ts = ?');
    let written = 0;
    let deleted = 0;
    transaction(this.db, () => {
      for (const ts of stored.keys()) {
        if (!fresh.has(ts)) {
          remove.run(ts);
          deleted++;
        }
      }
      for (const r of rows) {
        const old = stored.get(r.ts);
        const wh = Math.round(r.wh * 10) / 10;
        if (old && old.session === r.session && old.car === r.car && old.certainty === r.certainty && Math.abs(old.wh - wh) < 0.05) continue;
        upsert.run(r.ts, r.session, r.car, r.certainty, wh);
        written++;
      }
    });
    return { written, deleted };
  }

  private meta(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value || undefined;
  }

  private setMeta(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value);
  }
}

/** The charging rows of a span, by quarter. */
export function chargingRows(db: Db, from: UnixSeconds, to: UnixSeconds): Map<UnixSeconds, ChargingRow> {
  const rows = db.prepare('SELECT ts, session, car, certainty, wh FROM ev_charging WHERE ts >= ? AND ts < ? ORDER BY ts').all(from, to) as unknown as ChargingRow[];
  return new Map(rows.map((r) => [r.ts, { ts: r.ts, session: r.session, car: r.car, certainty: r.certainty, wh: r.wh }]));
}
