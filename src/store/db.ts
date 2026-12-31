import { DatabaseSync } from 'node:sqlite';
import { METRIC_KEY_PATTERN } from '../catalog/types.ts';

/**
 * SQLite through Node's built-in `node:sqlite` (no native dependency to build for arm64).
 * The module is still flagged experimental in Node 24: everything that touches it lives in `src/store/`,
 * so switching to `better-sqlite3` would only change this folder.
 */
export type Db = DatabaseSync;

/** Tables holding one column per metric of a group. */
export type WideTable = 'process' | 'counters';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS process (ts INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS counters (ts INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS hourly (
  metric TEXT NOT NULL, hour INTEGER NOT NULL,
  avg REAL NOT NULL, min REAL NOT NULL, max REAL NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY (metric, hour)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  ts INTEGER NOT NULL,
  ts_end INTEGER,
  data TEXT
);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS events_kind_ts ON events (kind, ts);
CREATE TABLE IF NOT EXISTS daily_reports (date TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS weather (ts INTEGER PRIMARY KEY, temp REAL NOT NULL);
-- SolarEdge photovoltaic system, one row per quarter hour (src/solaredge/): energies in Wh, battery state at the quarter.
CREATE TABLE IF NOT EXISTS solar (
  ts INTEGER PRIMARY KEY,
  pv_wh REAL, import_wh REAL, export_wh REAL, charge_wh REAL, discharge_wh REAL,
  battery_wh REAL, battery_soe REAL
);
-- Electric-car charging recognised in the house consumption (src/solaredge/charging.ts), one row per quarter:
-- the session's start, the most likely car and how sure that is, the car's energy in the quarter (Wh).
CREATE TABLE IF NOT EXISTS ev_charging (
  ts INTEGER PRIMARY KEY, session INTEGER NOT NULL, car TEXT NOT NULL, certainty TEXT NOT NULL, wh REAL NOT NULL
);
-- Regulated charges of domestic electricity as ARERA publishes them, one row per month (src/tariff/arera.ts).
CREATE TABLE IF NOT EXISTS regulated_charges (month TEXT PRIMARY KEY, data TEXT NOT NULL, fetched INTEGER NOT NULL) WITHOUT ROWID;
-- Power meters, one row per minute and device: the Tuya plugs of the water heater ('dhw') and of its
-- recirculation pump ('recirc'), the Shelly of the electric radiator ('radiator'; no voltage or current).
CREATE TABLE IF NOT EXISTS plug (
  device TEXT NOT NULL, ts INTEGER NOT NULL,
  power_w REAL NOT NULL, voltage_v REAL, current_a REAL,
  PRIMARY KEY (device, ts)
) WITHOUT ROWID;
-- Hot-water recirculation (src/recirc/): the probe on the hot pipe at the manifold (°C, each change) and
-- the motion seen in the bathroom (the start of each detection).
CREATE TABLE IF NOT EXISTS pipe_temp (ts INTEGER PRIMARY KEY, temp REAL NOT NULL);
CREATE TABLE IF NOT EXISTS motion (ts INTEGER PRIMARY KEY);
-- The bathroom's temperature from the same Hue sensor (°C, each change; src/hue/temperature.ts).
CREATE TABLE IF NOT EXISTS bath_temp (ts INTEGER PRIMARY KEY, temp REAL NOT NULL);
`;
// hour_totals (sums of each hour for the period totals) is created and versioned by src/report/period.ts.

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  // WAL + NORMAL: crash-safe, few fsyncs (microSD wear). busy_timeout covers the Litestream reader.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

/** Adds the missing metric columns (additive only: columns of removed metrics are kept, just no longer written). */
export function syncColumns(db: Db, table: WideTable, keys: readonly string[]): string[] {
  const existing = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
  const added: string[] = [];
  for (const key of keys) {
    if (!METRIC_KEY_PATTERN.test(key)) throw new Error(`Unsafe column name: ${key}`);
    if (existing.has(key)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN "${key}" REAL`);
    added.push(key);
  }
  return added;
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
