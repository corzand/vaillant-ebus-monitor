import { dirname, join } from 'node:path';
import type { ChargingConfig } from './analytics/ev-charging.ts';
import { HOME_TIME_ZONE, localDate, localToUtc } from './analytics/time.ts';
import type { MailConfig } from './notify/notifier.ts';
import type { GridCorrection } from './solaredge/grid.ts';
import type { SolarEdgeConfig } from './solaredge/sync.ts';
import { PORTAL_URL } from './offers/portal.ts';
import { ARERA_URL } from './tariff/arera.ts';
import { parseSchedule, type KwhCharge, type Schedule, type Tariff, type YearCharge } from './tariff/tariff.ts';
import type { PlugConfig } from './tuya/plug.ts';
import type { Outlet } from './tuya/protocol35.ts';
import type { StripConfig } from './tuya/strip.ts';
import type { ShellyConfig } from './shelly/meter.ts';
import type { HueConfig } from './hue/bridge.ts';
import type { RecircInputsConfig } from './recirc/inputs.ts';
import type { PyronixConfig } from './pyronix/protocol.ts';
import type { TahomaConfig } from './tahoma/client.ts';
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
  /**
   * Cloudflare Access for the watch app (watch/): the AUD tag of the application on the path
   * `/api/watch` (ACCESS_WATCH_AUD), which opens that route alone. Unset = no watch from outside.
   */
  watchAccess: { teamDomain: string; aud: string } | undefined;
  /** SolarEdge photovoltaic data from the cloud API (read only); unset = not read. */
  solarEdge: (SolarEdgeConfig & { tokenFile: string }) | undefined;
  /**
   * Tuya power-monitoring plugs read on the LAN (read only): the water heater (TUYA_DHW_*) and its
   * recirculation pump (TUYA_RECIRC_*). The electric radiator is behind a Shelly with a power meter
   * (SHELLY_RADIATOR_HOST), also only read. A device without settings is not read.
   */
  plugs: { dhw?: PlugConfig; recirc?: PlugConfig; radiator?: ShellyConfig };
  /**
   * A Tuya power strip (TUYA_STRIP_*) feeding the water heater, its recirculation pump or both, in place
   * of the plugs above: a device with an outlet on the strip is read there, whatever TUYA_DHW_* or
   * TUYA_RECIRC_* say.
   */
  strip: StripConfig | undefined;
  /**
   * DHW_OUTLET_GUARD=on: the water heater's outlet on the strip, found off, is switched on again
   * (src/control/outlet-guard.ts). Never off.
   */
  dhwOutletGuard: boolean;
  /**
   * PRESENCE_QUESTION=on: the watch asks whether anybody is at home when the radiator heats and nobody has
   * been in the bathroom for an hour (src/control/presence-question.ts).
   */
  presenceQuestion: boolean;
  /**
   * Hot-water recirculation (src/recirc/), read only: the probe on the hot pipe through Zigbee2MQTT
   * (RECIRC_PROBE_TOPIC on MQTT_URL) and motion in the bathroom from a Hue bridge (HUE_BRIDGE, HUE_KEY,
   * HUE_MOTION_SENSOR). Unset without RECIRC_PROBE_TOPIC.
   */
  recirc: RecircInputsConfig | undefined;
  /**
   * The Hue bridge with the bathroom's sensor (HUE_BRIDGE, HUE_KEY, HUE_MOTION_SENSOR): its
   * temperature is read whenever it is set, motion only for the recirculation, and the home's lights are
   * shown. Read only, but for the lights with `lightsControl`.
   */
  hue: HueConfig | undefined;
  /**
   * RECIRC_CONTROL=on: the recirculation routine may switch the pump's plug (src/control/recirc.ts),
   * when it is also turned on in the dashboard. Needs RECIRC_PROBE_TOPIC and TUYA_RECIRC_*, or the
   * pump's outlet on the strip.
   */
  recircControl: boolean;
  /**
   * RADIATOR_CONTROL=on: the radiator routine may switch the Shelly (src/control/radiator.ts), when it is
   * also turned on in the dashboard. Needs SHELLY_RADIATOR_HOST and the Hue bridge.
   */
  radiatorControl: boolean;
  /**
   * HUE_LIGHTS_CONTROL=on: the dashboard may switch the lights of the Hue bridge (src/control/lights.ts),
   * only when a person asks. Without it they are only shown. Needs HUE_BRIDGE.
   */
  lightsControl: boolean;
  /** A Somfy TaHoma's local API (TAHOMA_HOST, TAHOMA_TOKEN): its RTS shutters are listed in the dashboard. */
  tahoma: TahomaConfig | undefined;
  /**
   * TAHOMA_SHUTTERS_CONTROL=on: the dashboard may move the shutters (src/control/shutters.ts), only when a
   * person asks. Needs TAHOMA_HOST and TAHOMA_TOKEN.
   */
  shuttersControl: boolean;
  /**
   * A Pyronix Enforcer or Euro alarm through PyronixCloud (PYRONIX_*), read in the dashboard: only with the
   * login of Cloudflare Access, never from the home network without it.
   */
  pyronix: PyronixConfig | undefined;
  /**
   * PYRONIX_AREAS_CONTROL=on: the dashboard may set and unset the alarm's areas (src/control/alarm.ts), only when
   * a person asks. Needs PYRONIX_*.
   */
  alarmAreasControl: boolean;
  /**
   * PYRONIX_GATE_OUTPUT: the number of the alarm's output that is the gate's button, which the dashboard may press
   * when a person asks (src/control/alarm.ts); null = the outputs are only shown. Needs PYRONIX_*.
   */
  alarmGateOutput: number | null;
  /**
   * PYRONIX_WATCH=on: what the dashboard may command of the alarm, the watch may too (src/web/watch-alarm.ts). Whoever
   * has the watch's token can then unset the alarm and open the gate.
   */
  alarmOnWatch: boolean;
  /**
   * VOICE_TOKEN: what a voice assistant may ask of the alarm panel, through the bridge in voice/ and with this secret
   * (src/control/voice.ts): the gate with VOICE_GATE=on, one area with VOICE_AREA. Unset = nothing.
   */
  voice: { token: string; gate: boolean; area: number | null } | undefined;
  /**
   * Electric-car charging recognised in the house consumption (src/solaredge/charging.ts): the
   * cars (EV_CARS) and, for a winter without heat-pump readings, its heating bands (EV_BANDS_*).
   * Unset = not recognised.
   */
  charging: ChargingConfig | undefined;
  /** The electricity tariff (TARIFF_*), for the cost of the grid import; unset = no cost shown. */
  tariff: Tariff | undefined;
  /** The home is the household's residence (TARIFF_RESIDENT, default yes): regulated charges and offers differ. */
  resident: boolean;
  /**
   * TARIFF_REGULATED=arera: dispatching, transport and system charges from the monthly file ARERA
   * publishes (src/tariff/arera.ts) instead of the TARIFF_ settings, from its first month on.
   */
  regulatedFromArera: { url: string } | undefined;
  /**
   * The weekly scan of the Portale Offerte for a cheaper fixed-price offer (src/offers/): the home's
   * zone as ISTAT codes and whether it is the household's residence. Unset (OFFERS_ZONE) = no scan.
   */
  offers: OffersConfig | undefined;
}

export interface OffersConfig {
  region: string;
  province: string;
  municipality: string;
  resident: boolean;
  portalUrl: string;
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
    watchAccess: watchAccess(env),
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
      ...optional('radiator', shellyConfig(env, 'SHELLY_RADIATOR')),
    },
    strip: stripConfig(env),
    dhwOutletGuard: dhwOutletGuard(env),
    presenceQuestion: presenceQuestion(env),
    recirc: recircConfig(env),
    hue: hueConfig(env),
    recircControl: recircControl(env),
    radiatorControl: radiatorControl(env),
    lightsControl: lightsControl(env),
    tahoma: tahomaConfig(env),
    shuttersControl: shuttersControl(env),
    pyronix: pyronixConfig(env),
    alarmAreasControl: alarmAreasControl(env),
    alarmGateOutput: alarmGateOutput(env),
    alarmOnWatch: alarmOnWatch(env),
    voice: voiceConfig(env),
    charging: chargingConfig(env),
    tariff: tariffConfig(env),
    resident: residentConfig(env),
    regulatedFromArera: regulatedConfig(env),
    offers: offersConfig(env),
  };
}

function watchAccess(env: NodeJS.ProcessEnv): Config['watchAccess'] {
  const aud = env['ACCESS_WATCH_AUD'];
  if (!aud) return undefined;
  const teamDomain = env['ACCESS_TEAM_DOMAIN'];
  if (!teamDomain) throw new Error('ACCESS_WATCH_AUD needs ACCESS_TEAM_DOMAIN');
  // The same tag would not limit anything: the dashboard's opens every route.
  if (aud === env['ACCESS_AUD']) throw new Error('ACCESS_WATCH_AUD is the tag of a separate Access application, not ACCESS_AUD');
  return { teamDomain, aud };
}

function residentConfig(env: NodeJS.ProcessEnv): boolean {
  const resident = env['TARIFF_RESIDENT'] || 'yes';
  if (resident !== 'yes' && resident !== 'no') throw new Error('TARIFF_RESIDENT is yes or no');
  return resident === 'yes';
}

function regulatedConfig(env: NodeJS.ProcessEnv): Config['regulatedFromArera'] {
  const source = env['TARIFF_REGULATED'];
  if (!source || source === 'settings') return undefined;
  if (source !== 'arera') throw new Error(`TARIFF_REGULATED is arera or settings, got "${source}"`);
  if (!env['TARIFF_ENERGY_EUR_KWH']) throw new Error('TARIFF_REGULATED needs the TARIFF_ settings');
  return { url: env['TARIFF_ARERA_URL'] || ARERA_URL };
}

/** OFFERS_ZONE=region/province/municipality, ISTAT codes (e.g. 08/037/037006); the household as TARIFF_RESIDENT says. */
export function offersConfig(env: NodeJS.ProcessEnv): OffersConfig | undefined {
  const zone = env['OFFERS_ZONE'];
  if (!zone) return undefined;
  const m = /^(\d{2})\/(\d{3})\/(\d{6})$/.exec(zone.trim());
  if (!m) throw new Error(`OFFERS_ZONE: expected ISTAT codes region/province/municipality like 08/037/037006, got "${zone}"`);
  if (!m[3]!.startsWith(m[2]!)) throw new Error('OFFERS_ZONE: the municipality code starts with its province code');
  return { region: m[1]!, province: m[2]!, municipality: m[3]!, resident: residentConfig(env), portalUrl: env['OFFERS_PORTAL_URL'] || PORTAL_URL };
}

const TARIFF_KWH: Record<KwhCharge, string> = {
  energy: 'TARIFF_ENERGY_EUR_KWH',
  dispatch: 'TARIFF_DISPATCH_EUR_KWH',
  network: 'TARIFF_NETWORK_EUR_KWH',
  system: 'TARIFF_SYSTEM_EUR_KWH',
  excise: 'TARIFF_EXCISE_EUR_KWH',
};
const TARIFF_YEAR: Record<YearCharge, string> = {
  supplyFixed: 'TARIFF_SUPPLY_EUR_YEAR',
  networkFixed: 'TARIFF_NETWORK_EUR_YEAR',
  systemFixed: 'TARIFF_SYSTEM_EUR_YEAR',
};

/**
 * The tariff, from TARIFF_* (see deploy/.env.example): each a schedule, `[YYYY-MM-DD:]value,...`.
 * TARIFF_ENERGY_EUR_KWH is required and its first date starts the tariff; every other schedule must
 * cover it from there. Unset everywhere = no tariff.
 */
export function tariffConfig(env: NodeJS.ProcessEnv): Tariff | undefined {
  const names = [...Object.values(TARIFF_KWH), ...Object.values(TARIFF_YEAR), 'TARIFF_NETWORK_EUR_KW_YEAR', 'TARIFF_POWER_KW', 'TARIFF_VAT', 'TARIFF_EXPORT_EUR_KWH'];
  if (!names.some((n) => env[n])) return undefined;
  if (!env['TARIFF_ENERGY_EUR_KWH']) throw new Error('TARIFF_ENERGY_EUR_KWH is required with the other TARIFF_ settings');
  const schedule = (name: string, bands = false) => (env[name] ? parseSchedule(name, env[name]!, { bands }) : []);
  const kwh = Object.fromEntries(Object.entries(TARIFF_KWH).map(([k, n]) => [k, schedule(n, true)])) as Record<KwhCharge, Schedule>;
  const year = Object.fromEntries(Object.entries(TARIFF_YEAR).map(([k, n]) => [k, schedule(n)])) as Record<YearCharge, Schedule>;
  const powerEurPerKwYear = schedule('TARIFF_NETWORK_EUR_KW_YEAR');
  const powerKw = schedule('TARIFF_POWER_KW');
  const vat = env['TARIFF_VAT'] ? schedule('TARIFF_VAT') : parseSchedule('TARIFF_VAT', '0.10');
  const exportValue = env['TARIFF_EXPORT_EUR_KWH'] ? schedule('TARIFF_EXPORT_EUR_KWH', true) : undefined;
  const start = kwh.energy[0]!.from;

  if (powerEurPerKwYear.length > 0 && powerKw.length === 0) throw new Error('TARIFF_NETWORK_EUR_KW_YEAR needs TARIFF_POWER_KW');
  if (powerKw.some((s) => s.values[0] <= 0)) throw new Error('TARIFF_POWER_KW must be positive');
  if (vat.some((s) => !(s.values[0] >= 0 && s.values[0] < 1))) throw new Error('TARIFF_VAT is a rate between 0 and 1, e.g. 0.10');
  if (kwh.energy.some((s) => s.values.some((v) => v < 0))) throw new Error('TARIFF_ENERGY_EUR_KWH cannot be negative');
  const covered: [string, Schedule][] = [
    ...Object.entries(TARIFF_KWH).map(([k, n]): [string, Schedule] => [n, kwh[k as KwhCharge]]),
    ...Object.entries(TARIFF_YEAR).map(([k, n]): [string, Schedule] => [n, year[k as YearCharge]]),
    ['TARIFF_NETWORK_EUR_KW_YEAR', powerEurPerKwYear],
    ['TARIFF_POWER_KW', powerKw],
    ['TARIFF_VAT', vat],
  ];
  for (const [name, s] of covered) {
    if (s.length > 0 && s[0]!.from > start) {
      throw new Error(`${name} starts after TARIFF_ENERGY_EUR_KWH: give it a value from ${Number.isFinite(start) ? localDate(start) : 'the start'} (0 if there is none)`);
    }
  }
  return { start, kwh, year, powerEurPerKwYear, powerKw, vat, ...(exportValue ? { export: exportValue } : {}) };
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

function stripConfig(env: NodeJS.ProcessEnv): StripConfig | undefined {
  const host = env['TUYA_STRIP_HOST'];
  const localKey = env['TUYA_STRIP_KEY'];
  if (!host && !localKey) return undefined;
  if (!host || !localKey) throw new Error('TUYA_STRIP_HOST and TUYA_STRIP_KEY go together');
  if (Buffer.byteLength(localKey) !== 16) throw new Error('TUYA_STRIP_KEY must be 16 characters');
  const dhwOutlet = outlet(env, 'TUYA_STRIP_DHW_OUTLET');
  const recircOutlet = outlet(env, 'TUYA_STRIP_RECIRC_OUTLET');
  if (dhwOutlet === undefined && recircOutlet === undefined) throw new Error('TUYA_STRIP_HOST needs TUYA_STRIP_DHW_OUTLET or TUYA_STRIP_RECIRC_OUTLET');
  const awayOutlet = outlet(env, 'TUYA_STRIP_AWAY_OUTLET');
  // The water heater's outlet must never be the one switched.
  if (dhwOutlet === recircOutlet) throw new Error('TUYA_STRIP_DHW_OUTLET and TUYA_STRIP_RECIRC_OUTLET must differ');
  if (awayOutlet !== undefined && (awayOutlet === dhwOutlet || awayOutlet === recircOutlet)) throw new Error('TUYA_STRIP_AWAY_OUTLET must differ from the other outlets');
  if (awayOutlet !== undefined && env['RADIATOR_CONTROL'] !== 'on') throw new Error('TUYA_STRIP_AWAY_OUTLET needs RADIATOR_CONTROL=on');
  const recircW = Number(env['TUYA_STRIP_RECIRC_W'] || 7.5);
  // Below 1 W the pump would never count as running (RECIRC_ON_W).
  if (!(recircW >= 1 && recircW <= 200)) throw new Error('TUYA_STRIP_RECIRC_W: expected 1 to 200 W');
  return {
    host,
    port: int(env, 'TUYA_STRIP_PORT', 6668),
    localKey,
    timeoutMs: int(env, 'TUYA_STRIP_TIMEOUT_MS', 3000),
    ...optional('dhwOutlet', dhwOutlet),
    ...optional('recircOutlet', recircOutlet),
    ...optional('awayOutlet', awayOutlet),
    recircW,
  };
}

function dhwOutletGuard(env: NodeJS.ProcessEnv): boolean {
  if (env['DHW_OUTLET_GUARD'] !== 'on') return false;
  if (!env['TUYA_STRIP_HOST'] || !env['TUYA_STRIP_DHW_OUTLET']) throw new Error('DHW_OUTLET_GUARD=on needs TUYA_STRIP_HOST and TUYA_STRIP_DHW_OUTLET');
  return true;
}

function presenceQuestion(env: NodeJS.ProcessEnv): boolean {
  if (env['PRESENCE_QUESTION'] !== 'on') return false;
  if (!env['TUYA_STRIP_HOST'] || !env['TUYA_STRIP_AWAY_OUTLET']) throw new Error('PRESENCE_QUESTION=on needs TUYA_STRIP_HOST and TUYA_STRIP_AWAY_OUTLET');
  return true;
}

function outlet(env: NodeJS.ProcessEnv, name: string): Outlet | undefined {
  const raw = env[name];
  if (!raw) return undefined;
  if (raw !== '1' && raw !== '2' && raw !== '3') throw new Error(`${name}: expected 1, 2 or 3, got "${raw}"`);
  return Number(raw) as Outlet;
}

function shellyConfig(env: NodeJS.ProcessEnv, prefix: string): ShellyConfig | undefined {
  const host = env[`${prefix}_HOST`];
  if (!host) return undefined;
  // The address ends in a URL: only a name or an IP address, never a path or a port.
  if (!/^[A-Za-z0-9.-]+$/.test(host)) throw new Error(`${prefix}_HOST: expected a name or an IP address, got "${host}"`);
  return { host, port: int(env, `${prefix}_PORT`, 80), timeoutMs: int(env, `${prefix}_TIMEOUT_MS`, 3000) };
}

function recircControl(env: NodeJS.ProcessEnv): boolean {
  if (env['RECIRC_CONTROL'] !== 'on') return false;
  const onStrip = Boolean(env['TUYA_STRIP_HOST'] && env['TUYA_STRIP_RECIRC_OUTLET']);
  if (!env['RECIRC_PROBE_TOPIC'] || !(onStrip || env['TUYA_RECIRC_HOST'])) throw new Error('RECIRC_CONTROL=on needs RECIRC_PROBE_TOPIC and TUYA_RECIRC_* or TUYA_STRIP_RECIRC_OUTLET');
  // On the strip, stripConfig has already checked that the two outlets differ.
  if (onStrip) return true;
  // The water heater's plug must never be the one switched.
  if (env['TUYA_RECIRC_ID'] === env['TUYA_DHW_ID'] || env['TUYA_RECIRC_HOST'] === env['TUYA_DHW_HOST']) {
    throw new Error('RECIRC_CONTROL=on: TUYA_RECIRC_* must be a different plug from TUYA_DHW_*');
  }
  return true;
}

function radiatorControl(env: NodeJS.ProcessEnv): boolean {
  if (env['RADIATOR_CONTROL'] !== 'on') return false;
  if (!env['SHELLY_RADIATOR_HOST'] || !env['HUE_BRIDGE']) throw new Error('RADIATOR_CONTROL=on needs SHELLY_RADIATOR_HOST and HUE_BRIDGE');
  return true;
}

function lightsControl(env: NodeJS.ProcessEnv): boolean {
  if (env['HUE_LIGHTS_CONTROL'] !== 'on') return false;
  if (!env['HUE_BRIDGE']) throw new Error('HUE_LIGHTS_CONTROL=on needs HUE_BRIDGE and HUE_KEY');
  return true;
}

function tahomaConfig(env: NodeJS.ProcessEnv): TahomaConfig | undefined {
  const host = env['TAHOMA_HOST'];
  const token = env['TAHOMA_TOKEN'];
  if (Boolean(host) !== Boolean(token)) throw new Error('TAHOMA_HOST and TAHOMA_TOKEN go together');
  if (!host || !token) return undefined;
  // http://<host>:<port> is for the fake box of the tests and `npm run dev`.
  const plain = /^http:\/\/([A-Za-z0-9.-]+):(\d+)$/.exec(host);
  if (!plain && !/^[A-Za-z0-9.-]+$/.test(host)) throw new Error(`TAHOMA_HOST: expected a name or an IP address, got "${host}"`);
  return plain ? { host: plain[1]!, token, httpPort: Number(plain[2]) } : { host, token };
}

function shuttersControl(env: NodeJS.ProcessEnv): boolean {
  if (env['TAHOMA_SHUTTERS_CONTROL'] !== 'on') return false;
  if (!env['TAHOMA_HOST']) throw new Error('TAHOMA_SHUTTERS_CONTROL=on needs TAHOMA_HOST and TAHOMA_TOKEN');
  return true;
}

function alarmAreasControl(env: NodeJS.ProcessEnv): boolean {
  if (env['PYRONIX_AREAS_CONTROL'] !== 'on') return false;
  if (!env['PYRONIX_SYSTEM_ID']) throw new Error('PYRONIX_AREAS_CONTROL=on needs PYRONIX_SYSTEM_ID, PYRONIX_APP_PASSWORD and PYRONIX_USER_CODE');
  return true;
}

function alarmOnWatch(env: NodeJS.ProcessEnv): boolean {
  if (env['PYRONIX_WATCH'] !== 'on') return false;
  if (!alarmAreasControl(env) && alarmGateOutput(env) === null) throw new Error('PYRONIX_WATCH=on needs PYRONIX_AREAS_CONTROL or PYRONIX_GATE_OUTPUT: the watch shows only what it can command');
  return true;
}

function voiceConfig(env: NodeJS.ProcessEnv): Config['voice'] {
  const token = env['VOICE_TOKEN'];
  const gate = env['VOICE_GATE'] === 'on';
  const area = env['VOICE_AREA'] ? Number(env['VOICE_AREA']) : null;
  if (!token) {
    if (gate || area !== null) throw new Error('VOICE_GATE and VOICE_AREA need VOICE_TOKEN');
    return undefined;
  }
  // It opens the gate: not a word somebody might guess.
  if (!/^[\w-]{32,}$/.test(token)) throw new Error('VOICE_TOKEN: expected at least 32 letters and digits');
  if (!gate && area === null) throw new Error('VOICE_TOKEN needs VOICE_GATE=on or VOICE_AREA: nothing else can be asked by voice');
  if (gate && alarmGateOutput(env) === null) throw new Error('VOICE_GATE=on needs PYRONIX_GATE_OUTPUT');
  if (area !== null && (!Number.isInteger(area) || area < 0 || area > 255)) throw new Error(`VOICE_AREA: expected the number of an area, 0 to 255, got "${env['VOICE_AREA']}"`);
  if (area !== null && !alarmAreasControl(env)) throw new Error('VOICE_AREA needs PYRONIX_AREAS_CONTROL=on');
  return { token, gate, area };
}

function alarmGateOutput(env: NodeJS.ProcessEnv): number | null {
  const output = env['PYRONIX_GATE_OUTPUT'];
  if (!output) return null;
  if (!/^\d{1,3}$/.test(output) || Number(output) > 255) throw new Error(`PYRONIX_GATE_OUTPUT: expected the number of an output, 0 to 255, got "${output}"`);
  if (!env['PYRONIX_SYSTEM_ID']) throw new Error('PYRONIX_GATE_OUTPUT needs PYRONIX_SYSTEM_ID, PYRONIX_APP_PASSWORD and PYRONIX_USER_CODE');
  return Number(output);
}

const PYRONIX_CLOUD = 'wss://app.pyronixcloud.com';

/** The errors name the variable and never its value: they end up in the log. */
function pyronixConfig(env: NodeJS.ProcessEnv): PyronixConfig | undefined {
  const names = ['PYRONIX_SYSTEM_ID', 'PYRONIX_APP_PASSWORD', 'PYRONIX_USER_CODE'] as const;
  const [id, appPassword, userCode] = names.map((n) => env[n] ?? '') as [string, string, string];
  if (!id && !appPassword && !userCode) return undefined;
  if (!id || !appPassword || !userCode) throw new Error(`${names.join(', ')} go together`);
  const systemId = id.toUpperCase();
  const deviceName = env['PYRONIX_DEVICE_NAME'] || 'Casa';
  const url = env['PYRONIX_URL'] || PYRONIX_CLOUD;
  if (!/^[A-Z0-9]{8}$/.test(systemId)) throw new Error('PYRONIX_SYSTEM_ID: expected 8 letters and digits (the 32 of an EnforcerX are not supported)');
  if (appPassword.length > 31) throw new Error('PYRONIX_APP_PASSWORD: more than 31 characters are not supported');
  if (!/^\d{4,8}$/.test(userCode)) throw new Error('PYRONIX_USER_CODE: expected 4 to 8 digits');
  // The protocol has no way to write these.
  if (/[<>&]/.test(appPassword + deviceName)) throw new Error('PYRONIX_APP_PASSWORD and PYRONIX_DEVICE_NAME cannot hold <, > or &');
  // The credentials go to PyronixCloud only; ws:// on this computer is the fake one of the tests and `npm run dev`.
  if (url !== PYRONIX_CLOUD && !isFakePyronix(url)) throw new Error('PYRONIX_URL: only for a fake cloud, ws://127.0.0.1:<port>');
  if (url === PYRONIX_CLOUD && !(env['ACCESS_TEAM_DOMAIN'] && env['ACCESS_AUD'])) throw new Error('PYRONIX_SYSTEM_ID needs ACCESS_TEAM_DOMAIN and ACCESS_AUD: the alarm is shown only with a login');
  return { systemId, appPassword, userCode, deviceName, url };
}

export const isFakePyronix = (url: string): boolean => /^ws:\/\/127\.0\.0\.1:\d+$/.test(url);

function recircConfig(env: NodeJS.ProcessEnv): RecircInputsConfig | undefined {
  const probeTopic = env['RECIRC_PROBE_TOPIC'];
  if (!probeTopic) return undefined;
  return { mqttUrl: env['MQTT_URL'] || 'mqtt://mosquitto:1883', probeTopic, ...optional('hue', hueConfig(env)) };
}

function hueConfig(env: NodeJS.ProcessEnv): HueConfig | undefined {
  const bridge = env['HUE_BRIDGE'];
  const key = env['HUE_KEY'];
  if (Boolean(bridge) !== Boolean(key)) throw new Error('HUE_BRIDGE and HUE_KEY go together');
  if (!bridge || !key) return undefined;
  const sensor = env['HUE_MOTION_SENSOR'];
  // http://<host>:<port> is for the fake bridge of the tests and `npm run dev`.
  const plain = /^http:\/\/([A-Za-z0-9.-]+):(\d+)$/.exec(bridge);
  return { host: plain ? plain[1]! : bridge, key, ...(sensor ? { sensor } : {}), ...(plain ? { httpPort: Number(plain[2]) } : {}) };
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
