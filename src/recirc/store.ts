import type { UnixSeconds } from '../analytics/types.ts';
import type { Db } from '../store/db.ts';

/** Readings of the pipe probe and motion in the bathroom, as stored (src/store/db.ts). */

/** A reading is kept when the temperature changed, or a quarter of an hour after the last kept one. */
export const PIPE_KEEP_SEC = 900;

export function storePipeTemp(db: Db, ts: UnixSeconds, temp: number): boolean {
  const last = db.prepare('SELECT ts, temp FROM pipe_temp ORDER BY ts DESC LIMIT 1').get() as { ts: number; temp: number } | undefined;
  if (last && last.temp === temp && ts - last.ts < PIPE_KEEP_SEC) return false;
  db.prepare('INSERT OR REPLACE INTO pipe_temp (ts, temp) VALUES (?, ?)').run(ts, temp);
  return true;
}

export function pipeTemps(db: Db, from: UnixSeconds, to: UnixSeconds): { ts: UnixSeconds; temp: number }[] {
  return (db.prepare('SELECT ts, temp FROM pipe_temp WHERE ts >= ? AND ts < ? ORDER BY ts').all(from, to) as { ts: number; temp: number }[]).map((r) => ({ ts: r.ts, temp: r.temp }));
}

export function storeMotion(db: Db, ts: UnixSeconds): void {
  db.prepare('INSERT OR IGNORE INTO motion (ts) VALUES (?)').run(ts);
}

export function motions(db: Db, from: UnixSeconds, to: UnixSeconds): UnixSeconds[] {
  return (db.prepare('SELECT ts FROM motion WHERE ts >= ? AND ts < ? ORDER BY ts').all(from, to) as { ts: number }[]).map((r) => r.ts);
}

export function lastMotion(db: Db): UnixSeconds | null {
  return (db.prepare('SELECT MAX(ts) AS ts FROM motion').get() as { ts: number | null }).ts;
}

/** Same retention as the minute readings. */
export function runRecircRetention(db: Db, now: UnixSeconds, retentionDays: number): number {
  const before = now - retentionDays * 86_400;
  return Number(db.prepare('DELETE FROM pipe_temp WHERE ts < ?').run(before).changes) + Number(db.prepare('DELETE FROM motion WHERE ts < ?').run(before).changes);
}

/** The temperature a Zigbee2MQTT message carries (°C); null for messages without one. */
export function probeTemperature(payload: Buffer): number | null {
  try {
    const t = (JSON.parse(payload.toString('utf8')) as { temperature?: unknown }).temperature;
    return typeof t === 'number' && Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}
