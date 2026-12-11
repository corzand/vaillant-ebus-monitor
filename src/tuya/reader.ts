import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import type { Db } from '../store/db.ts';
import { readPlug, type PlugConfig, type PlugReading } from './plug.ts';
import type { PlugRow } from './summary.ts';

/** Names of the plugs in the `plug` table: the water heater and its recirculation pump. */
export const DHW_DEVICE = 'dhw';
export const RECIRC_DEVICE = 'recirc';
export type PlugDevice = typeof DHW_DEVICE | typeof RECIRC_DEVICE;

export interface PlugStatus {
  lastReadingTs: UnixSeconds | null;
  lastReading: PlugReading | null;
  failuresInARow: number;
  lastError: string | null;
}

/** Attempts per minute and the wait between them: 3 × (5 s timeout + 10 s) stays inside the minute. */
export const ATTEMPTS = 3;
export const RETRY_DELAY_MS = 10_000;

/**
 * Reads one plug once a minute and stores one row. Read only: the request names only
 * the plug's read-only data points (src/tuya/protocol.ts). A plug at the edge of WiFi coverage
 * often misses one connection, so a failed reading is tried again twice within the minute; if all
 * attempts fail the minute is a gap (the plug keeps no history that could fill it later).
 */
export class PlugReader {
  readonly device: PlugDevice;
  private readonly db: Db;
  private readonly config: PlugConfig;
  private readonly log: Logger;
  private readonly read: (config: PlugConfig, now: number) => Promise<PlugReading>;
  private readonly sleep: (ms: number) => Promise<void>;
  private state: PlugStatus = { lastReadingTs: null, lastReading: null, failuresInARow: 0, lastError: null };
  private running = false;

  constructor(
    db: Db,
    device: PlugDevice,
    config: PlugConfig,
    log: Logger,
    read = readPlug,
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  ) {
    this.device = device;
    this.db = db;
    this.config = config;
    this.log = log;
    this.read = read;
    this.sleep = sleep;
  }

  async tick(now: UnixSeconds): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      let reading: PlugReading | undefined;
      let ts = now;
      for (let attempt = 1; ; attempt++) {
        try {
          reading = await this.read(this.config, ts);
          break;
        } catch (err) {
          if (attempt >= ATTEMPTS) throw err;
          await this.sleep(RETRY_DELAY_MS);
          ts = now + Math.round((attempt * (RETRY_DELAY_MS + this.config.timeoutMs)) / 1000);
        }
      }
      storePlugReading(this.db, this.device, ts, reading);
      if (this.state.failuresInARow > 0) this.log('info', 'plug answering again', { device: this.device, failures: this.state.failuresInARow });
      this.state = { lastReadingTs: ts, lastReading: reading, failuresInARow: 0, lastError: null };
    } catch (err) {
      const message = (err as Error).message;
      if (this.state.failuresInARow === 0) this.log('warn', 'plug reading failed', { device: this.device, error: message });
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
