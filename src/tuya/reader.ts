import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import { readShelly, type ShellyConfig } from '../shelly/meter.ts';
import type { Db } from '../store/db.ts';
import { readPlug, type PlugConfig, type PlugReading } from './plug.ts';
import type { Meter } from './strip.ts';
import type { PlugRow } from './summary.ts';

/** Names of the devices in the `plug` table: the water heater, its recirculation pump, the electric radiator. */
export const DHW_DEVICE = 'dhw';
export const RECIRC_DEVICE = 'recirc';
export const RADIATOR_DEVICE = 'radiator';
export type PlugDevice = typeof DHW_DEVICE | typeof RECIRC_DEVICE | typeof RADIATOR_DEVICE;

/** A Tuya plug, a Shelly with a meter or an outlet of a power strip: the same reader stores them all. */
export type MeterConfig = PlugConfig | ShellyConfig | Meter;

const readMeter = (config: MeterConfig, now: number): Promise<PlugReading> =>
  'read' in config ? config.read() : 'localKey' in config ? readPlug(config, now) : readShelly(config);

export interface PlugStatus {
  lastReadingTs: UnixSeconds | null;
  lastReading: PlugReading | null;
  failuresInARow: number;
  lastError: string | null;
}

/**
 * Retries within the minute: a new attempt 2 s after a failed one, until one succeeds or 50 s have
 * passed (the next minute starts a new reading). Failures at the edge of WiFi coverage are random,
 * so short regular retries do better than a growing backoff.
 */
export const RETRY_DELAY_MS = 2_000;
export const READ_WINDOW_MS = 50_000;
/** How often a plug is looked at between its minute readings, where the moment it switches matters. */
export const GLANCE_SEC = 5;

/**
 * Reads one plug once a minute and stores one row. Read only: the request names only
 * the plug's read-only data points (src/tuya/protocol.ts), or a Shelly's status (src/shelly/meter.ts). A plug at the edge of WiFi coverage
 * often misses a connection, so a failed reading is tried again within the minute; if all attempts
 * fail the minute is a gap (the plug keeps no history that could fill it later). `glance` looks at the
 * plug between those readings.
 */
export class PlugReader {
  readonly device: PlugDevice;
  private readonly db: Db;
  private readonly config: MeterConfig;
  private readonly log: Logger;
  private readonly read: (config: MeterConfig, now: number) => Promise<PlugReading>;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly clock: () => number;
  private state: PlugStatus = { lastReadingTs: null, lastReading: null, failuresInARow: 0, lastError: null };
  private running = false;
  private glancing: Promise<void> | null = null;
  /** The minute reading under way, and a command (src/control/recirc.ts) under way. */
  private reading: Promise<void> | null = null;
  private commanding: Promise<unknown> | null = null;

  constructor(
    db: Db,
    device: PlugDevice,
    config: MeterConfig,
    log: Logger,
    read = readMeter,
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    clock = () => Date.now(),
  ) {
    this.device = device;
    this.db = db;
    this.config = config;
    this.log = log;
    this.read = read;
    this.sleep = sleep;
    this.clock = clock;
  }

  async tick(now: UnixSeconds): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.reading = this.readMinute(now).finally(() => {
      this.running = false;
      this.reading = null;
    });
    await this.reading;
  }

  private async readMinute(now: UnixSeconds): Promise<void> {
    try {
      const started = this.clock();
      // The plug accepts one connection at a time: a look or a command under way ends first.
      await this.glancing;
      await this.commanding;
      let reading: PlugReading;
      let ts = now + Math.round((this.clock() - started) / 1000);
      for (;;) {
        try {
          reading = await this.read(this.config, ts);
          break;
        } catch (err) {
          if (this.clock() - started + RETRY_DELAY_MS + this.config.timeoutMs > READ_WINDOW_MS) throw err;
          await this.sleep(RETRY_DELAY_MS);
          ts = now + Math.round((this.clock() - started) / 1000);
        }
      }
      storePlugReading(this.db, this.device, ts, reading);
      if (this.state.failuresInARow > 0) this.log('info', 'plug answering again', { device: this.device, failures: this.state.failuresInARow });
      this.state = { lastReadingTs: ts, lastReading: reading, failuresInARow: 0, lastError: null };
    } catch (err) {
      const message = (err as Error).message;
      if (this.state.failuresInARow === 0) this.log('warn', 'plug reading failed', { device: this.device, error: message });
      this.state = { ...this.state, failuresInARow: this.state.failuresInARow + 1, lastError: message };
    }
  }

  /**
   * Runs `fn` with the plug to itself: after the reading, look or command under way, and with the
   * others waiting (a look is skipped). For the recirculation controller's switch commands.
   */
  async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    while (this.glancing || this.reading || this.commanding) await (this.commanding ?? this.glancing ?? this.reading);
    const work = fn();
    const mine = work.then(
      () => {},
      () => {},
    );
    this.commanding = mine;
    try {
      return await work;
    } finally {
      if (this.commanding === mine) this.commanding = null;
    }
  }

  /**
   * One look between the minute readings: stored only when the load has gone above or below `onW` since
   * the last reading, so a run starts and ends within GLANCE_SEC of the truth without a row every few
   * seconds. No retry and no failure count: the next look is moments away, and the minute readings say
   * whether the plug answers.
   */
  async glance(now: UnixSeconds, onW: number): Promise<void> {
    const before = this.state.lastReading;
    if (this.running || this.glancing || this.commanding || before === null) return;
    this.glancing = (async () => {
      try {
        const reading = await this.read(this.config, now);
        if ((reading.powerW >= onW) !== (before.powerW >= onW)) storePlugReading(this.db, this.device, now, reading);
        this.state = { ...this.state, lastReadingTs: now, lastReading: reading };
      } catch {
        // Tried again at the next look.
      } finally {
        this.glancing = null;
      }
    })();
    await this.glancing;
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
