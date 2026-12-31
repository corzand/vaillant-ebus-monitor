import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import type { Db } from '../store/db.ts';
import { hueGet, sensorDevice, serviceOf, type HueConfig } from './bridge.ts';

/**
 * The bathroom's temperature, from the thermometer inside the Hue motion sensor: asked to the bridge once
 * a minute (read only) and stored in `bath_temp`. The bridge keeps the last value of a sensor that no
 * longer answers, so its connection is asked too: a value is good only while the sensor is connected.
 */

export interface HueTemperatureReading {
  temp: number;
  /** When the value last changed, as the bridge says; null if it does not. */
  changed: UnixSeconds | null;
  /** Charge of the sensor's batteries, %; null if unknown. */
  battery: number | null;
}

export interface BathTempStatus {
  /** Last minute with a good answer, and its value. */
  lastTs: UnixSeconds | null;
  lastTemp: number | null;
  changedTs: UnixSeconds | null;
  battery: number | null;
  failuresInARow: number;
  lastError: string | null;
}

interface ServiceIds {
  temperature: string;
  connectivity: string | undefined;
  power: string | undefined;
}

const BASE = '/clip/v2/resource';

export async function sensorServices(config: HueConfig): Promise<ServiceIds> {
  const device = sensorDevice(await hueGet(config, `${BASE}/device`), config.sensor);
  const temperature = serviceOf(device, 'temperature');
  if (!temperature) throw new Error(`Hue: "${device.metadata?.name ?? device.id}" has no temperature sensor`);
  return { temperature, connectivity: serviceOf(device, 'zigbee_connectivity'), power: serviceOf(device, 'device_power') };
}

interface TemperatureResource {
  enabled?: boolean;
  temperature?: { temperature?: unknown; temperature_valid?: unknown; temperature_report?: { temperature?: unknown; changed?: string } };
}

/** The reading of a `temperature` resource; throws when the bridge does not vouch for the value. */
export function parseTemperature(resource: TemperatureResource | undefined): { temp: number; changed: UnixSeconds | null } {
  const t = resource?.temperature;
  const temp = t?.temperature_report?.temperature ?? t?.temperature;
  if (typeof temp !== 'number' || !Number.isFinite(temp)) throw new Error('Hue: no temperature in the answer');
  if (resource?.enabled === false) throw new Error('Hue: the sensor is turned off in the Hue app');
  if (t?.temperature_valid === false) throw new Error('Hue: temperature not valid');
  const changed = Date.parse(t?.temperature_report?.changed ?? '');
  return { temp, changed: Number.isFinite(changed) ? Math.floor(changed / 1000) : null };
}

export async function readHueTemperature(config: HueConfig, ids: ServiceIds): Promise<HueTemperatureReading> {
  const [temperature, connectivity, power] = await Promise.all([
    hueGet<TemperatureResource>(config, `${BASE}/temperature/${ids.temperature}`),
    ids.connectivity ? hueGet<{ status?: string }>(config, `${BASE}/zigbee_connectivity/${ids.connectivity}`) : [],
    ids.power ? hueGet<{ power_state?: { battery_level?: number } }>(config, `${BASE}/device_power/${ids.power}`) : [],
  ]);
  const status = connectivity[0]?.status;
  if (status !== undefined && status !== 'connected') throw new Error(`Hue: sensor ${status}`);
  return { ...parseTemperature(temperature[0]), battery: power[0]?.power_state?.battery_level ?? null };
}

export class HueTemperature {
  private readonly db: Db;
  private readonly config: HueConfig;
  private readonly log: Logger;
  private ids: ServiceIds | null = null;
  private running = false;
  private state: BathTempStatus = { lastTs: null, lastTemp: null, changedTs: null, battery: null, failuresInARow: 0, lastError: null };

  constructor(db: Db, config: HueConfig, log: Logger) {
    this.db = db;
    this.config = config;
    this.log = log;
  }

  status(): BathTempStatus {
    return { ...this.state };
  }

  /** One reading, stored. Never throws: a failure is counted and logged once. */
  async tick(now: UnixSeconds): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      this.ids ??= await sensorServices(this.config);
      const reading = await readHueTemperature(this.config, this.ids);
      storeBathTemp(this.db, now, reading.temp);
      if (this.state.failuresInARow > 0) this.log('info', 'bathroom temperature back', { failures: this.state.failuresInARow });
      this.state = { lastTs: now, lastTemp: reading.temp, changedTs: reading.changed, battery: reading.battery, failuresInARow: 0, lastError: null };
    } catch (err) {
      const message = (err as Error).message;
      // The sensor may have been replaced: its ids are looked up again.
      this.ids = null;
      if (this.state.failuresInARow === 0) this.log('warn', 'bathroom temperature not read', { error: message });
      this.state = { ...this.state, failuresInARow: this.state.failuresInARow + 1, lastError: message };
    } finally {
      this.running = false;
    }
  }
}

/** A reading is kept when the temperature changed, or a quarter of an hour after the last kept one. */
export const BATH_KEEP_SEC = 900;

export function storeBathTemp(db: Db, ts: UnixSeconds, temp: number): boolean {
  const last = db.prepare('SELECT ts, temp FROM bath_temp ORDER BY ts DESC LIMIT 1').get() as { ts: number; temp: number } | undefined;
  if (last && last.temp === temp && ts - last.ts < BATH_KEEP_SEC) return false;
  db.prepare('INSERT OR REPLACE INTO bath_temp (ts, temp) VALUES (?, ?)').run(ts, temp);
  return true;
}

export function bathTemps(db: Db, from: UnixSeconds, to: UnixSeconds): { ts: UnixSeconds; temp: number }[] {
  return (db.prepare('SELECT ts, temp FROM bath_temp WHERE ts >= ? AND ts < ? ORDER BY ts').all(from, to) as { ts: number; temp: number }[]).map((r) => ({ ts: r.ts, temp: r.temp }));
}

/** Same retention as the minute readings. */
export function runBathRetention(db: Db, now: UnixSeconds, retentionDays: number): number {
  return Number(db.prepare('DELETE FROM bath_temp WHERE ts < ?').run(now - retentionDays * 86_400).changes);
}
