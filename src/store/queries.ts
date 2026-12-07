import { hourlyAggregate } from '../analytics/aggregate.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { METRIC_KEY_PATTERN } from '../catalog/types.ts';
import { transaction, type Db, type WideTable } from './db.ts';

export interface Series {
  ts: UnixSeconds[];
  values: Record<string, (number | null)[]>;
}

export interface StoredEvent {
  id: number;
  kind: string;
  ts: UnixSeconds;
  tsEnd: UnixSeconds | null;
  data: unknown;
}

/** Column names come from the catalog; checked again here because they end up in SQL text. */
function safeColumns(cols: readonly string[]): string[] {
  for (const c of cols) if (!METRIC_KEY_PATTERN.test(c)) throw new Error(`Unsafe column: ${c}`);
  return [...cols];
}

/** Raw rows of a wide table in [from, to). */
export function seriesRaw(db: Db, table: WideTable, cols: readonly string[], from: UnixSeconds, to: UnixSeconds): Series {
  const safe = safeColumns(cols);
  const rows = db
    .prepare(`SELECT ts${safe.map((c) => `, "${c}"`).join('')} FROM ${table} WHERE ts >= ? AND ts < ? ORDER BY ts`)
    .all(from, to) as Record<string, number | null>[];
  const series: Series = { ts: [], values: Object.fromEntries(safe.map((c) => [c, []])) };
  for (const row of rows) {
    series.ts.push(row['ts'] as number);
    for (const c of safe) series.values[c]!.push(row[c] ?? null);
  }
  return series;
}

/** Hourly averages in [from, to), one point per hour present in the `hourly` table. */
export function seriesHourly(db: Db, cols: readonly string[], from: UnixSeconds, to: UnixSeconds): Series {
  const safe = safeColumns(cols);
  const rows = db
    .prepare(`SELECT metric, hour, avg FROM hourly WHERE hour >= ? AND hour < ? AND metric IN (${safe.map(() => '?').join(', ')}) ORDER BY hour`)
    .all(from, to, ...safe) as { metric: string; hour: number; avg: number }[];
  const hours = [...new Set(rows.map((r) => r.hour))].sort((a, b) => a - b);
  const index = new Map(hours.map((h, i) => [h, i]));
  const values: Record<string, (number | null)[]> = Object.fromEntries(safe.map((c) => [c, hours.map(() => null)]));
  for (const r of rows) values[r.metric]![index.get(r.hour)!] = r.avg;
  return { ts: hours, values };
}

/**
 * Computes the hourly statistics of the process columns for the complete hours in [fromHour, toHour)
 * and stores them (replacing existing ones, so re-running is harmless).
 */
export function aggregateHours(db: Db, cols: readonly string[], fromHour: UnixSeconds, toHour: UnixSeconds): number {
  const raw = seriesRaw(db, 'process', cols, fromHour, toHour);
  const insert = db.prepare('INSERT OR REPLACE INTO hourly (metric, hour, avg, min, max, count) VALUES (?, ?, ?, ?, ?, ?)');
  let written = 0;
  transaction(db, () => {
    for (const col of cols) {
      const samples = raw.ts.map((ts, i) => ({ ts, value: raw.values[col]![i] ?? null }));
      for (const h of hourlyAggregate(samples)) {
        insert.run(col, h.hour, h.avg, h.min, h.max, h.count);
        written++;
      }
    }
  });
  return written;
}

export function latestHourAggregated(db: Db): UnixSeconds | null {
  return (db.prepare('SELECT max(hour) AS h FROM hourly').get() as { h: number | null }).h;
}

export function listEvents(db: Db, from: UnixSeconds, to: UnixSeconds, kinds?: readonly string[]): StoredEvent[] {
  const kindFilter = kinds && kinds.length > 0 ? ` AND kind IN (${kinds.map(() => '?').join(', ')})` : '';
  const rows = db
    .prepare(`SELECT id, kind, ts, ts_end, data FROM events WHERE ts >= ? AND ts < ?${kindFilter} ORDER BY ts DESC, id DESC LIMIT 1000`)
    .all(from, to, ...(kinds ?? [])) as { id: number; kind: string; ts: number; ts_end: number | null; data: string | null }[];
  return rows.map((r) => ({ id: r.id, kind: r.kind, ts: r.ts, tsEnd: r.ts_end, data: r.data === null ? null : JSON.parse(r.data) }));
}

export function insertEvent(db: Db, kind: string, ts: UnixSeconds, data: unknown, tsEnd: UnixSeconds | null = null): number {
  const result = db.prepare('INSERT INTO events (kind, ts, ts_end, data) VALUES (?, ?, ?, ?)').run(kind, ts, tsEnd, JSON.stringify(data));
  return Number(result.lastInsertRowid);
}

export function listDailyReports(db: Db, fromDate: string, toDate: string): { date: string; data: unknown }[] {
  const rows = db.prepare('SELECT date, data FROM daily_reports WHERE date >= ? AND date <= ? ORDER BY date DESC').all(fromDate, toDate) as {
    date: string;
    data: string;
  }[];
  return rows.map((r) => ({ date: r.date, data: JSON.parse(r.data) }));
}

/** Most recent row of a wide table, or `null` when the table is empty. */
export function latestRow(db: Db, table: WideTable): Record<string, number | null> | null {
  return (db.prepare(`SELECT * FROM ${table} ORDER BY ts DESC LIMIT 1`).get() as Record<string, number | null> | undefined) ?? null;
}
