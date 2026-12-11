import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import type { Db } from '../store/db.ts';
import { readPlug, type PlugConfig, type PlugReading } from './plug.ts';
import type { PlugRow } from './summary.ts';

/** Name of the plug in the `plug` table: the water heater (acqua calda sanitaria). */
export const DHW_DEVICE = 'dhw';

export interface PlugStatus {
  lastReadingTs: UnixSeconds | null;
  lastReading: PlugReading | null;
  failuresInARow: number;
  lastError: string | null;
}

/**
 * Reads the water-heater plug once a minute and stores one row. Read only: the request names only
 * the plug's read-only data points (src/tuya/protocol.ts). A failed reading leaves a gap.
 */
export class PlugReader {
  private readonly db: Db;
  private readonly config: PlugConfig;
  private readonly log: Logger;
  private readonly read: (config: PlugConfig, now: number) => Promise<PlugReading>;
  private state: PlugStatus = { lastReadingTs: null, lastReading: null, failuresInARow: 0, lastError: null };
  private running = false;

  constructor(db: Db, config: PlugConfig, log: Logger, read = readPlug) {
    this.db = db;
    this.config = config;
    this.log = log;
    this.read = read;
  }

  async tick(now: UnixSeconds): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const reading = await this.read(this.config, now);
      storePlugReading(this.db, DHW_DEVICE, now, reading);
      if (this.state.failuresInARow > 0) this.log('info', 'plug answering again', { failures: this.state.failuresInARow });
      this.state = { lastReadingTs: now, lastReading: reading, failuresInARow: 0, lastError: null };
    } catch (err) {
      const message = (err as Error).message;
      if (this.state.failuresInARow === 0) this.log('warn', 'plug reading failed', { error: message });
      this.state = { ...this.state, failuresInARow: this.state.failuresInARow + 1, lastError: message };
    } finally {
      this.running = false;
    }
  }

  status(): PlugStatus {
    return this.state;
  }
}

export function storePlugReading(db: Db, device: string, ts: UnixSeconds, r: PlugReading): void {
  db.prepare('INSERT OR REPLACE INTO plug (device, ts, power_w, voltage_v, current_a) VALUES (?, ?, ?, ?, ?)').run(device, ts, r.powerW, r.voltageV, r.currentA);
}

export function plugRows(db: Db, device: string, from: UnixSeconds, to: UnixSeconds): PlugRow[] {
  return (db.prepare('SELECT ts, power_w FROM plug WHERE device = ? AND ts >= ? AND ts < ? ORDER BY ts').all(device, from, to) as { ts: number; power_w: number }[]).map(
    (r) => ({ ts: r.ts, powerW: r.power_w }),
  );
}

/** Minute readings older than the retention go, as for the heat-pump minute data. */
export function runPlugRetention(db: Db, now: UnixSeconds, retentionDays: number): number {
  return Number(db.prepare('DELETE FROM plug WHERE ts < ?').run(now - retentionDays * 86_400).changes);
}
