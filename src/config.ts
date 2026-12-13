import { dirname, join } from 'node:path';
import type { ChargingConfig } from './analytics/ev-charging.ts';
import { HOME_TIME_ZONE, localToUtc } from './analytics/time.ts';
import type { MailConfig } from './notify/notifier.ts';
import type { GridCorrection } from './solaredge/grid.ts';
import type { SolarEdgeConfig } from './solaredge/sync.ts';
import type { PlugConfig } from './tuya/plug.ts';
import { DEFAULT_LOCATION, type Location } from './weather/open-meteo.ts';

export interface Config {
  /** ebusd HTTP API, e.g. http://ebusd:8080 inside the Docker network. */
  ebusdUrl: string;
  ebusdTimeoutMs: number;
  dbPath: string;
  /** How often buffered readings are written to SQLite. */
  flushIntervalSec: number;
  processIntervalSec: number;
  counterIntervalSec: number;
  /** Marker file that exists when the system clock is synchronised; unset = assume synchronised. */
  timeSyncFile: string | undefined;
  /** Readings kept in memory while the clock is not synchronised. */
  maxPendingSec: number;
  /** Consecutive failed rounds before the bus is considered down. */
  busDownThreshold: number;
  /** Wait before reading again the messages of a device that did not answer (the HMU goes deaf for up to ~19 s). */
  busRetryDelaySec: number;
  httpPort: number;
  /** Minute readings older than this are deleted (aggregates and events are kept). */
  rawRetentionDays: number;
  weatherLocation: Location;
  /** Unset = notifications only in the log. */
  mail: MailConfig | undefined;
  healthcheckSystemUrl: string | undefined;
  healthcheckBusUrl: string | undefined;
  /**
   * Setting the VRC 700 clock after a power cut (src/control/clock-sync.ts), one of the two bus writes.
   * Off unless CLOCK_SYNC=on. ebusctl runs on the ebusd host, port 8888.
   */
  clockSync: { enabled: boolean; ebusctlHost: string; ebusctlPort: number };
  /** The restart test of the phase 3 plan (src/control/restart-test.ts), the second bus write. Off unless RESTART_TEST=on. */
  restartTest: { enabled: boolean };
  /** The 4-day room-modulation test (src/control/modulation-test.ts), the third bus write. Off unless MODULATION_TEST=on. */
  modulationTest: { enabled: boolean };
  /** Login asked through the Cloudflare tunnel; unset = remote access refused. */
  remoteAuth: { user: string; password: string } | undefined;
  /** Cloudflare Access in front of the tunnel: team domain and the dashboard application's AUD tag. */
  access: { teamDomain: string; aud: string } | undefined;
  /** SolarEdge photovoltaic data from the cloud API (read only); unset = not read. */
  solarEdge: (SolarEdgeConfig & { tokenFile: string }) | undefined;
  /**
   * Tuya power-monitoring plugs read on the LAN (read only): the water heater (TUYA_DHW_*) and its
   * recirculation pump (TUYA_RECIRC_*). A plug without settings is not read.
   */
  plugs: { dhw?: PlugConfig; recirc?: PlugConfig };
  /**
   * Electric-car charging recognised in the house consumption (src/solaredge/charging.ts): the
   * cars (EV_CARS) and, for a winter without heat-pump readings, its heating bands (EV_BANDS_*).
   * Unset = not recognised.
   */
  charging: ChargingConfig | undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    ebusdUrl: env['EBUSD_URL'] ?? 'http://localhost:8080',
    ebusdTimeoutMs: int(env, 'EBUSD_TIMEOUT_MS', 10_000),
    dbPath: env['DB_PATH'] ?? './data/pdc-monitor.db',
    flushIntervalSec: int(env, 'FLUSH_INTERVAL_SEC', 300),
    processIntervalSec: int(env, 'PROCESS_INTERVAL_SEC', 60),
    counterIntervalSec: int(env, 'COUNTER_INTERVAL_SEC', 900),
    timeSyncFile: env['TIME_SYNC_FILE'] || undefined,
    maxPendingSec: int(env, 'MAX_PENDING_SEC', 24 * 3600),
    busDownThreshold: int(env, 'BUS_DOWN_THRESHOLD', 3),
    busRetryDelaySec: int(env, 'BUS_RETRY_DELAY_SEC', 20),
    httpPort: int(env, 'HTTP_PORT', 3000),
    rawRetentionDays: int(env, 'RAW_RETENTION_DAYS', 395),
    weatherLocation: {
      latitude: float(env, 'WEATHER_LATITUDE', DEFAULT_LOCATION.latitude),
      longitude: float(env, 'WEATHER_LONGITUDE', DEFAULT_LOCATION.longitude),
    },
    mail: mailConfig(env),
    healthcheckSystemUrl: env['HEALTHCHECK_SYSTEM_URL'] || undefined,
    healthcheckBusUrl: env['HEALTHCHECK_BUS_URL'] || undefined,
    remoteAuth: remoteAuth(env),
    access: env['ACCESS_TEAM_DOMAIN'] && env['ACCESS_AUD'] ? { teamDomain: env['ACCESS_TEAM_DOMAIN'], aud: env['ACCESS_AUD'] } : undefined,
    clockSync: {
      enabled: env['CLOCK_SYNC'] === 'on',
      ebusctlHost: env['EBUSCTL_HOST'] || new URL(env['EBUSD_URL'] ?? 'http://localhost:8080').hostname,
      ebusctlPort: int(env, 'EBUSCTL_PORT', 8888),
    },
    restartTest: { enabled: env['RESTART_TEST'] === 'on' },
    modulationTest: { enabled: env['MODULATION_TEST'] === 'on' },
    solarEdge: solarEdgeConfig(env),
    plugs: {
      ...optional('dhw', plugConfig(env, 'TUYA_DHW')),
      ...optional('recirc', plugConfig(env, 'TUYA_RECIRC')),
    },
    charging: chargingConfig(env),
  };
}

/**
 * EV_CARS=name:kW[:max kWh per session],... e.g. "Car A:2.4,Car B:3.0:11". The heating bands of a
 * winter without heat-pump readings: EV_BANDS_WEEKDAY and EV_BANDS_WEEKEND ("06:00-09:00,13:00-19:45"),
 * valid until EV_BANDS_UNTIL (a local date), with the heat pump at up to EV_BANDS_HEAT_PUMP_KW in a band.
 */
export function chargingConfig(env: NodeJS.ProcessEnv): ChargingConfig | undefined {
  const raw = env['EV_CARS'];
  if (!raw) return undefined;
  const cars = raw.split(',').map((item) => {
    const [name, kw, maxKwh] = item.split(':').map((s) => s.trim());
    const power = Number(kw);
    const max = maxKwh === undefined || maxKwh === '' ? undefined : Number(maxKwh);
    if (!name || !Number.isFinite(power) || power <= 0 || (max !== undefined && (!Number.isFinite(max) || max <= 0))) {
      throw new Error(`EV_CARS: expected name:kW[:max kWh], got "${item}"`);
    }
    return { name, kw: power, ...(max !== undefined ? { maxKwh: max } : {}) };
  });
  if (new Set(cars.map((c) => c.name)).size !== cars.length) throw new Error('EV_CARS: car names must differ');
  const weekday = env['EV_BANDS_WEEKDAY'];
  const weekend = env['EV_BANDS_WEEKEND'];
  const until = env['EV_BANDS_UNTIL'];
  if (!weekday && !weekend && !until) return { cars };
  if (!weekday || !weekend || !until) throw new Error('EV_BANDS_WEEKDAY, EV_BANDS_WEEKEND and EV_BANDS_UNTIL go together');
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(until);
  if (!date) throw new Error(`EV_BANDS_UNTIL: expected YYYY-MM-DD, got "${until}"`);
  return {
    cars,
    bands: {
      weekday: bandList('EV_BANDS_WEEKDAY', weekday),
      weekend: bandList('EV_BANDS_WEEKEND', weekend),
      until: localToUtc(Number(date[1]), Number(date[2]), Number(date[3]), 0, HOME_TIME_ZONE),
      heatPumpKw: float(env, 'EV_BANDS_HEAT_PUMP_KW', 2.5),
    },
  };
}

function bandList(name: string, raw: string): [number, number][] {
  return raw.split(',').map((item) => {
    const m = /^\s*(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})\s*$/.exec(item);
    const from = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
    const to = m ? Number(m[3]) * 60 + Number(m[4]) : NaN;
    if (!m || !(from < to) || to > 24 * 60) throw new Error(`${name}: expected HH:MM-HH:MM,..., got "${item}"`);
    return [from, to];
  });
}

function plugConfig(env: NodeJS.ProcessEnv, prefix: string): PlugConfig | undefined {
  const host = env[`${prefix}_HOST`];
  const deviceId = env[`${prefix}_ID`];
  const localKey = env[`${prefix}_KEY`];
  if (!host && !deviceId && !localKey) return undefined;
  if (!host || !deviceId || !localKey) throw new Error(`${prefix}_HOST, ${prefix}_ID and ${prefix}_KEY go together`);
  if (Buffer.byteLength(localKey) !== 16) throw new Error(`${prefix}_KEY must be 16 characters`);
  return { host, port: int(env, `${prefix}_PORT`, 6668), deviceId, localKey, timeoutMs: int(env, `${prefix}_TIMEOUT_MS`, 3000) };
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

function solarEdgeConfig(env: NodeJS.ProcessEnv): Config['solarEdge'] {
  const clientId = env['SOLAREDGE_CLIENT_ID'];
  const clientSecret = env['SOLAREDGE_CLIENT_SECRET'];
  const siteId = env['SOLAREDGE_SITE_ID'];
  if (!clientId && !clientSecret && !siteId) return undefined;
  if (!clientId || !clientSecret || !siteId) throw new Error('SOLAREDGE_CLIENT_ID, SOLAREDGE_CLIENT_SECRET and SOLAREDGE_SITE_ID go together');
  return {
    clientId,
    clientSecret,
    siteId,
    intervalSec: int(env, 'SOLAREDGE_INTERVAL_MIN', 120) * 60,
    monthlyCalls: int(env, 'SOLAREDGE_MONTHLY_CALLS', 1800),
    ...optional('gridCorrection', gridCorrection(env)),
    tokenFile: env['SOLAREDGE_TOKEN_FILE'] || join(dirname(env['DB_PATH'] ?? './data/pdc-monitor.db'), 'solaredge-token.json'),
  };
}

/**
 * SOLAREDGE_GRID_SCALE (and SOLAREDGE_GRID_OFFSET_WH, SOLAREDGE_GRID_CORRECTION_UNTIL): the grid
 * meter reads `scale` times the real import and export plus `offset` Wh per quarter, until a local date.
 */
export function gridCorrection(env: NodeJS.ProcessEnv): GridCorrection | undefined {
  const raw = env['SOLAREDGE_GRID_SCALE'];
  if (!raw) {
    if (env['SOLAREDGE_GRID_OFFSET_WH'] || env['SOLAREDGE_GRID_CORRECTION_UNTIL']) throw new Error('SOLAREDGE_GRID_OFFSET_WH and SOLAREDGE_GRID_CORRECTION_UNTIL need SOLAREDGE_GRID_SCALE');
    return undefined;
  }
  const scale = float(env, 'SOLAREDGE_GRID_SCALE', 1);
  if (!(scale > 0 && scale <= 2)) throw new Error(`SOLAREDGE_GRID_SCALE must be between 0 and 2, got "${raw}"`);
  const offsetWh = float(env, 'SOLAREDGE_GRID_OFFSET_WH', 0);
  if (offsetWh < 0) throw new Error('SOLAREDGE_GRID_OFFSET_WH cannot be negative');
  const until = env['SOLAREDGE_GRID_CORRECTION_UNTIL'];
  if (!until) return { scale, offsetWh };
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(until);
  if (!date) throw new Error(`SOLAREDGE_GRID_CORRECTION_UNTIL: expected YYYY-MM-DD, got "${until}"`);
  return { scale, offsetWh, until: localToUtc(Number(date[1]), Number(date[2]), Number(date[3]), 0, HOME_TIME_ZONE) };
}

function remoteAuth(env: NodeJS.ProcessEnv): Config['remoteAuth'] {
  const password = env['DASHBOARD_PASSWORD'];
  if (!password) return undefined;
  if (password.length < 16) throw new Error('DASHBOARD_PASSWORD must be at least 16 characters');
  return { user: env['DASHBOARD_USER'] || 'pdc', password };
}

function mailConfig(env: NodeJS.ProcessEnv): MailConfig | undefined {
  const apiKey = env['RESEND_API_KEY'];
  if (!apiKey) return undefined;
  const to = env['MAIL_TO'];
  if (!to) throw new Error('MAIL_TO is required when RESEND_API_KEY is set');
  return {
    apiKey,
    from: env['MAIL_FROM'] || 'Pompa di calore <onboarding@resend.dev>',
    to,
    apiUrl: env['RESEND_API_URL'] || 'https://api.resend.com/emails',
  };
}

function int(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer, got "${raw}"`);
  return value;
}

function float(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, got "${raw}"`);
  return value;
}
