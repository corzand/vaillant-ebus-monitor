import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import type { Acquisition } from '../acquisition/acquisition.ts';
import type { TimeKeeper } from '../acquisition/time-keeper.ts';
import { HOME_TIME_ZONE, localDate, localToUtc } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { metricsOf, type Catalog } from '../catalog/types.ts';
import type { Logger } from '../log.ts';
import { buildPeriodSummary, localMidnights } from '../report/period.ts';
import { buildToday } from '../report/today.ts';
import { solarRows, type SolarSync } from '../solaredge/sync.ts';
import type { TariffProvider } from '../tariff/arera.ts';
import { periodCost } from '../tariff/tariff.ts';
import type { Bucket } from '../analytics/house.ts';
import { lastScan } from '../offers/scan.ts';
import { cyclesAnswer } from './cycles.ts';
import { chargingAnswer, energyAnswer, type EnergyDeps } from './energy.ts';
import { overviewAnswer, type OverviewAnswer } from './overview.ts';
import { isWatchCommand, orLate, runWatchCommand } from './watch-commands.ts';
import { alarmRows, areaOutcome, askAgainSec, gateOutcome, WATCH_KEEP_SEC, type AlarmCommand } from './watch-alarm.ts';
import { lightRows, parseScreenCommand, screenOf, shutterRows, WATCH_SCREENS, type ScreenAnswer, type ScreenCommand, type ScreenRow, type WatchScreen } from './watch-screens.ts';
import { timeOf, watchAnswer, type CommandOutcome, type WatchAnswer } from './watch.ts';
import { DHW_DEVICE, plugRows, RADIATOR_DEVICE, RECIRC_DEVICE, type PlugReader } from '../tuya/reader.ts';
import { dhwDays, quarterAverages, radiatorDays, summarizeDhw, summarizeRadiator, summarizeRecirc, type PlugRow } from '../tuya/summary.ts';
import type { Db } from '../store/db.ts';
import { insertEvent, latestRow, listDailyReports, listEvents, seriesHourly, seriesRaw, type Series } from '../store/queries.ts';
import type { Store } from '../store/store.ts';
import { accessToken } from './access-jwt.ts';
import { bathTemps, type HueTemperature } from '../hue/temperature.ts';
import type { RecircInputs } from '../recirc/inputs.ts';
import { parseAreasCommand, parseGateCommand, type AlarmControl, type AreasRefusal, type GateOutcome } from '../control/alarm.ts';
import { parseLightCommand, type HomeLights } from '../control/lights.ts';
import type { RadiatorController } from '../control/radiator.ts';
import { parseShutterCommand, type HomeShutters } from '../control/shutters.ts';
import { TahomaError } from '../tahoma/client.ts';
import type { AlarmView, HomeAlarm } from '../pyronix/alarm.ts';
import type { RecircController } from '../control/recirc.ts';
import type { AwaySwitch } from '../control/away.ts';
import { isVoiceCommand, type VoiceControl } from '../control/voice.ts';
import type { PresenceQuestion } from '../control/presence-question.ts';
import * as radiatorSettings from '../radiator/settings.ts';
import { DEFAULT_SETTINGS, LIMITS, rulesOf, validateSettings } from '../recirc/settings.ts';
import { simulate } from '../recirc/simulate.ts';
import { motions, pipeTemps } from '../recirc/store.ts';

export interface WebDeps {
  db: Db;
  store: Store;
  acquisition: Acquisition;
  catalog: Catalog;
  timeKeeper: TimeKeeper;
  /** Folder with the built dashboard (`web/dist`). */
  staticDir: string;
  log: Logger;
  /**
   * Credentials asked to requests arriving through the Cloudflare tunnel (they carry `cf-connecting-ip`).
   * Unset = remote requests are refused. Requests from the home network are not affected.
   */
  remoteAuth?: { user: string; password: string };
  /**
   * Cloudflare Access: a remote request with a valid Access token is let through (no password).
   * Unset = only `remoteAuth` applies.
   */
  access?: { verify(token: string): Promise<string | null> };
  /**
   * Cloudflare Access for the watch app (watch/), a separate application on the path `/api/watch` with
   * its own audience: its tokens open that path's two routes and nothing else. Unset = no watch from outside.
   */
  watchAccess?: { verify(token: string): Promise<string | null> };
  /** SolarEdge photovoltaic data; unset = not configured. */
  solar?: SolarSync;
  /** Names of the cars whose charging is recognised (EV_CARS), in their order; unset = none. */
  cars?: readonly string[];
  /** The electricity tariff in use: the grid quarters get their cost; unset = no cost. */
  tariff?: TariffProvider;
  /** Plugs of the water heater, of its recirculation pump and of the electric radiator; each unset = not configured. */
  plugs?: { dhw?: PlugReader; recirc?: PlugReader; radiator?: PlugReader };
  /** The bathroom's temperature, shown with the electric radiator; unset = not read. */
  bathTemp?: HueTemperature;
  /** Pipe probe and bathroom motion for the recirculation; unset = not read. */
  recirc?: RecircInputs;
  /** The recirculation routine (RECIRC_CONTROL=on); unset = not available. */
  recircControl?: RecircController;
  /** The "away" switch (TUYA_STRIP_AWAY_OUTLET), set from the watch; unset = there is none. */
  away?: AwaySwitch;
  /** "Are you at home?" (PRESENCE_QUESTION=on), shown on the watch; unset = never asked. */
  question?: Pick<PresenceQuestion, 'pending' | 'checkSec'>;
  /** The electric radiator's routine (RADIATOR_CONTROL=on); unset = not available. */
  radiatorControl?: RadiatorController;
  /** The lights of the Hue bridge, shown and (HUE_LIGHTS_CONTROL=on) switched; unset = no bridge. */
  lights?: HomeLights;
  /** The RTS shutters of a TaHoma, listed and (TAHOMA_SHUTTERS_CONTROL=on) moved; unset = no TaHoma. */
  shutters?: HomeShutters;
  /** The home's alarm (PYRONIX_*), for whoever has logged in with Cloudflare Access; unset = not configured. */
  alarm?: HomeAlarm;
  /** Its areas may be set and unset (PYRONIX_AREAS_CONTROL=on), its gate opened (PYRONIX_GATE_OUTPUT); unset = it is only shown. */
  alarmControl?: AlarmControl;
  /** The watch's own token opens the alarm's screen and commands too (PYRONIX_WATCH=on). */
  alarmOnWatch?: boolean;
  /** The bridge for the voice assistants (voice/), which knows the secret and is on this computer. */
  voice?: { token: string; control: VoiceControl };
  /** Only for the fake alarm of `npm run dev`. */
  alarmWithoutLogin?: boolean;
}

/** Above this span, series come from the hourly aggregates (keeps charts fast on the phone and the Pi). */
export const RAW_SERIES_MAX_SEC = 2 * 24 * 3600;
const MAX_SPAN_SEC = 400 * 24 * 3600;
const MAX_NOTE_LENGTH = 1000;
/** The route of the watch app, the only one open to its Access token. */
const WATCH_ROUTE = 'GET /api/watch';
const WATCH_COMMAND = 'POST /api/watch';
/** The watch waits for a command's outcome this long; the plug may take longer, tried three times. */
const WATCH_WAIT_MS = 10_000;
const LIGHT_SETTLE_MS = 400;
/** The bathroom's temperature (read every minute or so) is not shown on the watch when older than this. */
const BATH_OLD_SEC = 30 * 60;

/** A route answer that is not JSON: the OAuth redirect and its result page. */
class RawResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
  constructor(status: number, headers: Record<string, string>, body = '') {
    this.status = status;
    this.headers = headers;
    this.body = body;
  }
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

/**
 * Dashboard and JSON API. Nothing here writes to the bus. `POST /api/notes` writes a note into the
 * app's own database; the commands (`readCommand`) are the settings of the two routines, "heat now" on
 * the radiator, the lights, the shutters and the watch's few, each carried out by its controller within its own limits.
 */
export function createWebServer(deps: WebDeps): Server {
  const processKeys = new Set(metricsOf(deps.catalog, 'process').map(([k]) => k));

  const routes: Record<string, (req: IncomingMessage, url: URL) => Promise<unknown> | unknown> = {
    'GET /health': () => deps.acquisition.health(),
    // Liveness only (process up, database writable), independent of the bus: used by Docker and
    // by the deploy rollback, which must not undo a release just because the bus is down.
    'GET /health/live': () => ({ ok: deps.acquisition.health().lastFlushError === null, version: process.env['APP_VERSION'] ?? 'dev' }),
    'GET /api/catalog': () =>
      Object.fromEntries(Object.entries(deps.catalog).map(([k, d]) => [k, { group: d.group, label: d.label, unit: d.unit, verified: d.verified }])),
    'GET /api/now': () => now(deps),
    'GET /api/today': () => {
      const current = deps.timeKeeper.toUnix(deps.timeKeeper.stamp());
      if (current === null) throw new HttpError(503, 'Ora del sistema non ancora sincronizzata');
      return buildToday(deps.db, deps.store.pendingRows('process'), current);
    },
    // The first page in one answer: problems, now, today against yesterday at the same time, the last
    // 24 hours, offers, latest events.
    'GET /api/overview': () => overview(deps),
    // The same, in a few lines ready for the watch, and the watch's few commands (watch-commands.ts); with
    // ?screen=, the lights, the shutters or the alarm and theirs (watch-screens.ts). The watch's token opens these
    // two routes and nothing else. ?auto=1: the screen asks by itself, nobody has pressed.
    [WATCH_ROUTE]: async (req, url) => {
      const mine = await watchDeps(req, deps);
      const screen = screenOf(url.searchParams.get('screen'));
      if (screen === 'alarm' && !url.searchParams.has('auto')) mine.alarm?.connect();
      return watchScreen(mine, screen);
    },
    [WATCH_COMMAND]: async (req) => {
      const { command } = ((await readCommand(req)) ?? {}) as { command?: unknown };
      const screen = parseScreenCommand(command);
      if (screen) {
        const mine = await watchDeps(req, deps);
        return watchScreen(mine, screen.screen, screen.screen === 'alarm' ? await runAlarmCommand(mine, screen.command) : await runScreenCommand(mine, screen));
      }
      if (!isWatchCommand(command)) throw new HttpError(400, 'Comando sconosciuto');
      const work = runWatchCommand(command, { recirc: deps.recircControl, radiator: deps.radiatorControl, away: deps.away }, nowSec(), deps.log);
      if (!work) throw new HttpError(404, 'Comando non disponibile');
      return watch(await watchDeps(req, deps), { command, result: await orLate(work, WATCH_WAIT_MS) });
    },
    'GET /api/series': (_req, url) => series(deps, processKeys, url),
    // Totals of the dashboard period: counter, yield, estimated COP, compressor, cycles, flow, weather.
    'GET /api/summary': (_req, url) => {
      const current = deps.timeKeeper.toUnix(deps.timeKeeper.stamp());
      if (current === null) throw new HttpError(503, 'Ora del sistema non ancora sincronizzata');
      const { from, to } = span(url, 24 * 3600);
      return buildPeriodSummary(deps.db, deps.store.pendingRows('process'), from, to, current);
    },
    'GET /api/events': (_req, url) => {
      const { from, to } = span(url, 30 * 24 * 3600);
      const kinds = url.searchParams.get('kinds')?.split(',').filter(Boolean);
      return listEvents(deps.db, from, to, kinds);
    },
    // The compressor cycles of the span (default: the last 7 days), newest first, with energy and temperatures.
    'GET /api/cycles': (_req, url) => {
      const { from, to } = span(url, 7 * 24 * 3600);
      return cyclesAnswer(deps.db, from, to);
    },
    'GET /api/daily': (_req, url) => listDailyReports(deps.db, url.searchParams.get('from') ?? '0000-00-00', url.searchParams.get('to') ?? '9999-99-99'),
    'POST /api/notes': async (req) => addNote(deps, await readJson(req)),
    // Errors of the dashboard in the browser (index.html sends them), into the app's log: the only way
    // to see what a phone's console says. Nothing is stored; at most a few a minute.
    'POST /api/client-error': async (req) => clientError(deps, req, await readJson(req)),
    // Photovoltaic quarters (Wh) with the derived house consumption, and the state of the SolarEdge link;
    // with a tariff, the cost of the grid import.
    'GET /api/solar': (_req, url) => {
      const solar = requireSolar(deps);
      const { from, to } = span(url, 24 * 3600);
      const rows = solarRows(deps.db, from, to, solar.gridCorrection);
      if (!deps.tariff) return { status: solar.status(nowSec()), cars: deps.cars ?? [], rows, cost: null };
      // With a tariff: each quarter's cost of the import (VAT included) and the period's bill.
      const { perQuarter, summary } = periodCost(deps.tariff.current(), rows, from, to);
      const cost = { ...summary, regulatedUntil: deps.tariff.regulatedUntil() };
      return { status: solar.status(nowSec()), cars: deps.cars ?? [], rows: rows.map((r, i) => ({ ...r, costEur: perQuarter[i] })), cost };
    },
    // The house split into its parts, summed into bars (quarter, hour, day or month by the span unless
    // `bucket` says), with totals and the bill: what the "Energia e spesa" section draws.
    'GET /api/energy': (_req, url) => {
      const solar = requireSolar(deps);
      const { from, to } = span(url, 24 * 3600);
      const bucket = url.searchParams.get('bucket');
      if (bucket !== null && !BUCKETS.includes(bucket as Bucket)) throw new HttpError(400, 'Parametro bucket non valido');
      return { status: solar.status(nowSec()), cars: deps.cars ?? [], ...energyAnswer(energyDeps(deps, solar), from, to, nowSec(), deps.cars ?? [], (bucket as Bucket | null) ?? undefined) };
    },
    // The cars' charging sessions of the span (default: the last 30 days), with energy and cost.
    'GET /api/charging': (_req, url) => {
      const solar = requireSolar(deps);
      const { from, to } = span(url, 30 * 24 * 3600);
      return { cars: deps.cars ?? [], ...chargingAnswer(energyDeps(deps, solar), from, to) };
    },
    // The latest weekly scan of the Portale Offerte; null before the first.
    'GET /api/offers': () => ({ scan: lastScan(deps.db) }),
    // Water heater (aroSTOR) from its plug: totals of the period and power, per minute up to two days, per quarter beyond.
    'GET /api/dhw': (_req, url) => {
      const dhw = deps.plugs?.dhw;
      if (!dhw) throw new HttpError(404, 'Presa dell\'acqua calda non configurata');
      const { from, to } = span(url, 24 * 3600);
      const end = Math.min(to, nowSec());
      const rows = plugRows(deps.db, DHW_DEVICE, from, to);
      const recirc = deps.plugs?.recirc;
      // Over more than two days, also day by day (the dashboard draws bars instead of the power).
      const days = to - from > RAW_SERIES_MAX_SEC ? dhwDays(rows, dayStarts(from, end), from, end) : null;
      return {
        status: dhw.status(),
        summary: summarizeDhw(rows, from, end),
        series: powerSeries(rows, to - from),
        days,
        recirc: recirc ? { status: recirc.status(), summary: summarizeRecirc(plugRows(deps.db, RECIRC_DEVICE, from, to), from, end) } : null,
        // The pipe probe and the motions, up to two days (beyond, the chart shows days, not minutes).
        pipe: deps.recirc
          ? {
              status: deps.recirc.status(),
              readings: to - from > RAW_SERIES_MAX_SEC ? null : pipeTemps(deps.db, from, to),
              motions: to - from > RAW_SERIES_MAX_SEC ? null : motions(deps.db, from, to),
            }
          : null,
      };
    },
    // Electric radiator from its Shelly, like the water heater: totals, power, and days over more than two.
    'GET /api/radiator': (_req, url) => {
      const radiator = deps.plugs?.radiator;
      if (!radiator) throw new HttpError(404, 'Termosifone elettrico non configurato');
      const { from, to } = span(url, 24 * 3600);
      const end = Math.min(to, nowSec());
      const rows = plugRows(deps.db, RADIATOR_DEVICE, from, to);
      return {
        status: radiator.status(),
        summary: summarizeRadiator(rows, from, end),
        series: powerSeries(rows, to - from),
        days: to - from > RAW_SERIES_MAX_SEC ? radiatorDays(rows, dayStarts(from, end), from, end) : null,
        // The bathroom's temperature, up to two days, like the pipe probe.
        room: deps.bathTemp ? { status: deps.bathTemp.status(), readings: to - from > RAW_SERIES_MAX_SEC ? null : bathTemps(deps.db, from, to) } : null,
      };
    },
    // The radiator's routine: its settings and state, for the dashboard.
    'GET /api/radiator/routine': () => {
      const control = deps.radiatorControl;
      const { DEFAULT_SETTINGS: defaults, LIMITS: limits, MAX_WINDOWS: maxWindows } = radiatorSettings;
      return { available: Boolean(control), settings: control?.getSettings() ?? defaults, defaults, limits, maxWindows, status: control?.status(nowSec()) ?? null };
    },
    'POST /api/radiator/routine/settings': async (req) => {
      const control = requireRadiatorControl(deps);
      const checked = radiatorSettings.validateSettings({ ...control.getSettings(), ...((await readCommand(req)) as object) });
      if ('errors' in checked) throw new HttpError(400, checked.errors.join('; '));
      await control.update(checked.settings, nowSec());
      return { settings: control.getSettings(), status: control.status(nowSec()) };
    },
    // "Heat now" for some minutes, whatever the hours; 0 ends it.
    'POST /api/radiator/routine/boost': async (req) => {
      const control = requireRadiatorControl(deps);
      const { minutes } = ((await readCommand(req)) ?? {}) as { minutes?: unknown };
      if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0 || minutes > MAX_BOOST_MIN) throw new HttpError(400, `Durata: da 0 a ${MAX_BOOST_MIN} minuti`);
      if (!control.getSettings().enabled) throw new HttpError(409, 'La routine è spenta: attivala prima');
      await control.boost(minutes, nowSec());
      return { status: control.status(nowSec()) };
    },
    // The home's lights, room by room, as the Hue bridge has them now.
    'GET /api/lights': async () => {
      const { lights } = deps;
      if (!lights) return { available: false, control: false, rooms: [] };
      return { available: true, control: lights.control, rooms: await homeAnswer(deps, lights.rooms(), HUE_SILENT) };
    },
    // One command of a person to a light, a room or a scene: see parseLightCommand.
    'POST /api/lights': async (req) => {
      const { lights } = deps;
      if (!lights?.control) throw new HttpError(404, 'Comandi delle luci non attivi (HUE_LIGHTS_CONTROL)');
      const command = parseLightCommand(await readCommand(req));
      if (!command) throw new HttpError(400, 'Comando non valido');
      const result = await homeAnswer(deps, lights.run(command), HUE_SILENT);
      if (result === 'unknown') throw new HttpError(404, 'Luce, stanza o scena non trovata nel Bridge Hue');
      return { result };
    },
    // The RTS shutters, each with the last command the app sent: they never say where they are.
    'GET /api/shutters': async () => {
      const { shutters } = deps;
      if (!shutters) return { available: false, control: false, shutters: [] };
      return { available: true, control: shutters.control, shutters: await homeAnswer(deps, shutters.list(nowSec()), tahomaSilent) };
    },
    // One command of a person to one shutter: see parseShutterCommand.
    'POST /api/shutters': async (req) => {
      const { shutters } = deps;
      if (!shutters?.control) throw new HttpError(404, 'Comandi delle persiane non attivi (TAHOMA_SHUTTERS_CONTROL)');
      const command = parseShutterCommand(await readCommand(req));
      if (!command) throw new HttpError(400, 'Comando non valido');
      const last = await homeAnswer(deps, shutters.run(command, nowSec()), tahomaSilent);
      if (!last) throw new HttpError(404, 'Persiana non trovata nel TaHoma');
      return { last };
    },
    // The alarm as last read, and while it is connected the sign that somebody is looking. What it says (is it set,
    // which window is open) is only for who has logged in: the home network has no login.
    'GET /api/alarm': async (req) => {
      if (!deps.alarm) return { available: false };
      return (await alarmAllowed(req, deps)) ? alarmAnswer(deps.alarm.look(), deps) : { available: true, locked: true };
    },
    // A person asks to see the alarm as it is now: the app connects, for as long as the page is open.
    'POST /api/alarm/connect': async (req) => {
      if (!deps.alarm) throw new HttpError(404, 'Allarme non configurato (PYRONIX_SYSTEM_ID)');
      await readCommand(req);
      if (!(await alarmAllowed(req, deps))) throw new HttpError(403, "Serve l'accesso con il login");
      return alarmAnswer(deps.alarm.connect(), deps);
    },
    // One command of a person to one or more areas: see parseAreasCommand. Answers once the panel has said what it
    // made of it, or has said nothing for too long.
    'POST /api/alarm/areas': async (req) => {
      const { alarm, alarmControl } = deps;
      if (!alarm || !alarmControl?.powers.areas) throw new HttpError(404, "Comandi dell'allarme non attivi (PYRONIX_AREAS_CONTROL)");
      const command = parseAreasCommand(await readCommand(req));
      if (!(await alarmAllowed(req, deps))) throw new HttpError(403, "Serve l'accesso con il login");
      if (!command) throw new HttpError(400, 'Comando non valido');
      const outcome = await alarmControl.run(command);
      if (outcome in ALARM_REFUSALS) throw new HttpError(...ALARM_REFUSALS[outcome as AreasRefusal]);
      return { outcome, ...alarmAnswer(alarm.look(), deps) };
    },
    // A person presses the gate's button: the answer says that the command went out, not that the gate moved.
    'POST /api/alarm/gate': async (req) => {
      const { alarm, alarmControl } = deps;
      if (!alarm || !alarmControl || alarmControl.powers.gate === null) throw new HttpError(404, 'Comando del cancello non attivo (PYRONIX_GATE_OUTPUT)');
      const output = parseGateCommand(await readCommand(req));
      if (!(await alarmAllowed(req, deps))) throw new HttpError(403, "Serve l'accesso con il login");
      if (output === null) throw new HttpError(400, 'Comando non valido');
      const outcome = alarmControl.pressGate(output);
      if (outcome !== 'sent') throw new HttpError(...GATE_REFUSALS[outcome]);
      return alarmAnswer(alarm.look(), deps);
    },
    // What can be asked by voice, and a command said aloud: answered when it is known how it ended, which may take
    // minutes. Only for the bridge (voice/).
    'GET /api/voice': (req) => voiceOf(req, deps).powers,
    'POST /api/voice': async (req) => {
      const control = voiceOf(req, deps);
      const { command } = ((await readCommand(req)) ?? {}) as { command?: unknown };
      if (!isVoiceCommand(command)) throw new HttpError(400, 'Comando sconosciuto');
      if (!control.may(command)) throw new HttpError(404, 'Comando a voce non attivo');
      return { result: await control.run(command) };
    },
    // The recirculation routine: its settings and state, for the dashboard.
    'GET /api/recirc': () => {
      const control = deps.recircControl;
      if (!control) return { available: false, settings: DEFAULT_SETTINGS, defaults: DEFAULT_SETTINGS, limits: LIMITS, status: null };
      return { available: true, settings: control.getSettings(), defaults: DEFAULT_SETTINGS, limits: LIMITS, status: control.status(nowSec()) };
    },
    // New settings from the dashboard (the routine on or off, and its rules), checked against their limits.
    'POST /api/recirc/settings': async (req) => {
      const control = deps.recircControl;
      if (!control) throw new HttpError(404, 'Routine del ricircolo non disponibile (RECIRC_CONTROL)');
      const checked = validateSettings({ ...control.getSettings(), ...((await readCommand(req)) as object) });
      if ('errors' in checked) throw new HttpError(400, checked.errors.join('; '));
      await control.update(checked.settings, nowSec());
      return { settings: control.getSettings() };
    },
    // What given rules would have done over the last hours, against the current ones: the dashboard's preview.
    'POST /api/recirc/simulate': async (req, url) => {
      const hours = Math.min(168, Math.max(1, Number(url.searchParams.get('hours') ?? 48)));
      const current = deps.recircControl?.getSettings() ?? DEFAULT_SETTINGS;
      const checked = validateSettings({ ...current, ...((await readCommand(req)) as object) });
      if ('errors' in checked) throw new HttpError(400, checked.errors.join('; '));
      const to = nowSec();
      const from = to - hours * 3600;
      const sum = (rules: typeof current) => {
        const s = simulate(deps.db, from, to, rulesOf(rules));
        return { runs: s.runs.length, minutes: s.runs.reduce((a, r) => a + r.stop - r.start, 0) / 60, skipped: s.skipped.filter((k) => k.reason === 'warm').length, offHours: s.skipped.filter((k) => k.reason === 'hours').length, real: { runs: s.real.length, minutes: s.real.reduce((a, r) => a + r.end - r.start, 0) / 60 }, motions: s.motionsUsed };
      };
      return { hours, current: sum(current), proposed: sum(checked.settings) };
    },
    // Read-only consent to the SolarEdge cloud: the user logs in at SolarEdge and is sent back to the callback.
    'GET /solaredge/authorize': () => new RawResponse(302, { location: requireSolar(deps).startAuthorization(nowSec()), 'cache-control': 'no-store' }),
    'GET /solaredge/oauth/callback': async (_req, url) => {
      const solar = requireSolar(deps);
      const p = url.searchParams;
      try {
        await solar.completeAuthorization(
          { code: p.get('code'), siteId: p.get('site_id'), externalId: p.get('external_id'), error: p.get('error') },
          nowSec(),
        );
      } catch (err) {
        deps.log('warn', 'solaredge authorization failed', { error: (err as Error).message });
        return htmlPage(400, 'Autorizzazione SolarEdge non riuscita', (err as Error).message);
      }
      void solar.tick(nowSec(), true).then((r) => deps.log('info', 'solaredge first update', r));
      return htmlPage(200, 'Autorizzazione SolarEdge riuscita', 'I dati del fotovoltaico arrivano tra poco. Puoi chiudere questa pagina.');
    },
  };

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const routeName = `${req.method} ${url.pathname}`;
    if (
      isRemote(req) &&
      !(await accessAllowed(req, deps.access)) &&
      !((routeName === WATCH_ROUTE || routeName === WATCH_COMMAND) && (await accessAllowed(req, deps.watchAccess))) &&
      !remoteAllowed(req, deps.remoteAuth)
    ) {
      res.writeHead(deps.remoteAuth ? 401 : 403, {
        'Content-Type': 'text/plain; charset=utf-8',
        ...(deps.remoteAuth ? { 'WWW-Authenticate': 'Basic realm="Pompa di calore", charset="UTF-8"' } : {}),
      });
      res.end(deps.remoteAuth ? 'Accesso riservato' : 'Accesso remoto non configurato');
      return;
    }
    const route = routes[routeName];
    try {
      if (route) {
        const body = await route(req, url);
        if (body instanceof RawResponse) {
          res.writeHead(body.status, body.headers);
          res.end(body.body);
          return;
        }
        const status = url.pathname.startsWith('/health') && !(body as { ok: boolean }).ok ? 503 : 200;
        sendJson(res, status, body);
      } else if (req.method === 'GET') {
        serveStatic(deps.staticDir, url.pathname, res);
      } else {
        throw new HttpError(405, 'Metodo non consentito');
      }
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) deps.log('error', 'HTTP request failed', { path: url.pathname, error: (err as Error).message });
      sendJson(res, status, { error: (err as Error).message });
    }
  });
}

/**
 * Cloudflare adds `cf-connecting-ip` to every request coming through the tunnel, and a client cannot
 * remove it. Faking it from the home network only makes the server ask for the password.
 */
function isRemote(req: IncomingMessage): boolean {
  return req.headers['cf-connecting-ip'] !== undefined;
}

async function accessAllowed(req: IncomingMessage, access: WebDeps['access']): Promise<boolean> {
  const token = access ? accessToken(req.headers) : undefined;
  return token !== undefined && (await access!.verify(token)) !== null;
}

/** The voice commands, for who has the secret and does not come through the tunnel; to anybody else they do not exist. */
function voiceOf(req: IncomingMessage, { voice }: WebDeps): VoiceControl {
  const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (!voice || isRemote(req) || given === undefined || !sameSecret(given, voice.token)) throw new HttpError(404, 'Non trovato');
  return voice.control;
}

/** The alarm wants the login of Cloudflare Access wherever the request comes from. */
const alarmAllowed = async (req: IncomingMessage, deps: WebDeps): Promise<boolean> => deps.alarmWithoutLogin === true || (await accessAllowed(req, deps.access));

const alarmAnswer = (view: AlarmView, deps: WebDeps): object => ({ available: true, locked: false, areasControl: deps.alarmControl?.powers.areas ?? false, gateOutput: deps.alarmControl?.powers.gate ?? null, ...view });

const ALARM_REFUSALS: Record<AreasRefusal, [status: number, message: string]> = {
  notConnected: [409, 'La centrale non è collegata: premi «Leggi adesso»'],
  busy: [409, "C'è già un comando in corso"],
  unknownArea: [404, 'Area non trovata nella centrale'],
  notAllowed: [403, "Il codice utente dell'app non può farlo su queste aree"],
  levels: [409, 'Le centrali a livelli si possono solo leggere'],
};
const GATE_REFUSALS: Record<Exclude<GateOutcome, 'sent'>, [status: number, message: string]> = {
  notConnected: ALARM_REFUSALS.notConnected,
  notAGate: [404, "L'uscita non è il pulsante del cancello (PYRONIX_GATE_OUTPUT)"],
  tooSoon: [409, 'Doppio tocco: il cancello ha ricevuto un comando solo'],
};

function remoteAllowed(req: IncomingMessage, auth: WebDeps['remoteAuth']): boolean {
  if (!auth) return false;
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  if (sep < 0) return false;
  return sameSecret(decoded.slice(0, sep), auth.user) && sameSecret(decoded.slice(sep + 1), auth.password);
}

/** Constant-time comparison (of fixed-length hashes, so lengths do not leak either). */
function sameSecret(given: string, expected: string): boolean {
  const hash = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(hash(given), hash(expected));
}

/** The watch's screens of this home: only what may be commanded, the rest would take room for nothing. */
const watchScreens = ({ lights, shutters, alarm, alarmControl }: WebDeps): WatchScreen[] =>
  WATCH_SCREENS.filter((s) => (s === 'home' ? true : s === 'alarm' ? alarm && alarmControl : (s === 'lights' ? lights : shutters)?.control));

/**
 * What the watch's routes may use: the alarm only with PYRONIX_WATCH=on, and for a token, the watch's or the
 * dashboard's. Everybody else has a home without an alarm, on the home network too; so has another site's page.
 */
async function watchDeps(req: IncomingMessage, deps: WebDeps): Promise<WebDeps> {
  const { alarm, alarmControl, ...rest } = deps;
  const may = deps.alarmOnWatch === true && req.headers['sec-fetch-site'] !== 'cross-site' && ((await alarmAllowed(req, deps)) || (await accessAllowed(req, deps.watchAccess)));
  return may ? deps : rest;
}

/** One screen of the watch. A box that does not answer is a line on its own screen, not an error of the home. */
async function watchScreen(deps: WebDeps, screen: WatchScreen, outcome?: ScreenAnswer['outcome']): Promise<WatchAnswer | ScreenAnswer> {
  const screens = watchScreens(deps);
  if (screen === 'home' || !screens.includes(screen)) return watch(deps);
  const t = nowSec();
  if (screen === 'alarm') {
    const view = deps.alarm!.look(WATCH_KEEP_SEC);
    const { powers, gateTs } = deps.alarmControl!;
    const again = askAgainSec(view);
    return { v: 1, at: timeOf(t), screen, screens, title: 'Allarme', rows: alarmRows(view, powers, gateTs, t), ...(again === null ? {} : { again }), ...(view.connection === 'connecting' ? { waiting: true } : {}), ...(outcome ? { outcome } : {}) };
  }
  const rows = async (): Promise<ScreenRow[]> =>
    screen === 'lights' ? lightRows(await homeAnswer(deps, deps.lights!.rooms(), HUE_SILENT)) : shutterRows(await homeAnswer(deps, deps.shutters!.list(t), tahomaSilent), t);
  const silent = (err: unknown): ScreenRow[] => {
    if (!(err instanceof HttpError)) throw err;
    return [{ title: 'Nessuna risposta', detail: err.message, tone: 'bad' }];
  };
  return { v: 1, at: timeOf(t), screen, screens, title: screen === 'lights' ? 'Luci' : 'Persiane', rows: await rows().catch(silent), ...(outcome ? { outcome } : {}) };
}

/** A person's command from the watch to a light, a room or a shutter: the dashboard's, through the same controllers. */
async function runScreenCommand(deps: WebDeps, { screen, command }: Exclude<ScreenCommand, { screen: 'alarm' }>): Promise<NonNullable<ScreenAnswer['outcome']>> {
  const { lights, shutters } = deps;
  if (!(screen === 'lights' ? lights : shutters)?.control) throw new HttpError(404, 'Comando non disponibile');
  const no = (message: string) => ({ done: false, message });
  try {
    if (screen === 'shutters') return (await homeAnswer(deps, shutters!.run(command, nowSec()), tahomaSilent)) ? { done: true, message: '' } : no('Persiana non trovata');
    const result = await homeAnswer(deps, lights!.run(command), HUE_SILENT);
    // The bridge tells the new state a moment after it took the command.
    await new Promise((r) => setTimeout(r, LIGHT_SETTLE_MS));
    return result === 'done' ? { done: true, message: '' } : no(result === 'partly' ? 'Una luce potrebbe non aver risposto' : 'Luce non trovata');
  } catch (err) {
    if (err instanceof HttpError) return no(err.message);
    throw err;
  }
}

/** The same for the gate or an area. Without a connection nothing goes out, now or later: it connects, and the person presses again. */
async function runAlarmCommand({ alarm, alarmControl }: WebDeps, command: AlarmCommand): Promise<NonNullable<ScreenAnswer['outcome']>> {
  if (!alarm || !alarmControl || ('gate' in command ? alarmControl.powers.gate === null : !alarmControl.powers.areas)) throw new HttpError(404, 'Comando non disponibile');
  const result = 'gate' in command ? alarmControl.pressGate(command.gate, 'watch') : await orLate(alarmControl.run(command.areas, 'watch'), WATCH_WAIT_MS);
  if (result === 'notConnected') alarm.connect();
  return 'gate' in command ? gateOutcome(result as GateOutcome) : areaOutcome(result as Parameters<typeof areaOutcome>[0], command.areas);
}

function watch(deps: WebDeps, outcome?: CommandOutcome): WatchAnswer {
  const t = nowSec();
  const screens = watchScreens(deps);
  const { recircControl: control, radiatorControl, away } = deps;
  const pump = control?.status(t);
  const radiator = radiatorControl?.status(t);
  const bath = deps.bathTemp?.status();
  const answer = watchAnswer(
    overview(deps),
    {
      recirc: control && pump ? { ...pump, running: pump.running !== null, byWatch: pump.running?.reason === 'watch', request: control.requestState(t) } : null,
      radiator:
        radiatorControl && radiator
          ? { running: radiator.running !== null, boostUntil: radiator.boostUntil, target: radiatorControl.getSettings().target, ...radiatorControl.requestState(t) }
          : null,
      away: away ? { outSince: away.outSince(), asked: deps.question?.pending(t) ?? null, checkSec: deps.question?.checkSec(t) } : null,
      bathTemp: bath && bath.lastTs !== null && t - bath.lastTs <= BATH_OLD_SEC ? bath.lastTemp : null,
    },
    outcome,
  );
  return screens.length > 1 ? { ...answer, screen: 'home', screens } : answer;
}

function overview(deps: WebDeps): OverviewAnswer {
  const current = deps.timeKeeper.toUnix(deps.timeKeeper.stamp());
  if (current === null) throw new HttpError(503, 'Ora del sistema non ancora sincronizzata');
  const process = deps.acquisition.latest('process');
  const plugs = deps.plugs ?? {};
  return overviewAnswer(
    {
      db: deps.db,
      health: deps.acquisition.health(),
      process: process ? { ts: deps.timeKeeper.toUnix(process.stamp), values: process.values } : null,
      pending: deps.store.pendingRows('process'),
      solar: deps.solar ? { energy: energyDeps(deps, deps.solar), authorized: deps.solar.status(current).authorized } : null,
      cars: deps.cars ?? [],
      plugs: { ...(plugs.dhw ? { dhw: plugs.dhw.status() } : {}), ...(plugs.recirc ? { recirc: plugs.recirc.status() } : {}), ...(plugs.radiator ? { radiator: plugs.radiator.status() } : {}) },
    },
    current,
  );
}

function now(deps: WebDeps) {
  const process = deps.acquisition.latest('process');
  const counter = latestRow(deps.db, 'counters');
  return {
    health: deps.acquisition.health(),
    process: process ? { ts: deps.timeKeeper.toUnix(process.stamp), values: process.values } : null,
    parameters: Object.fromEntries(deps.store.currentParameters()),
    counters: counter,
  };
}

function series(deps: WebDeps, processKeys: Set<string>, url: URL): Series & { resolution: 'raw' | 'hour' } {
  const cols = (url.searchParams.get('cols') ?? '').split(',').filter(Boolean);
  if (cols.length === 0) throw new HttpError(400, 'Parametro cols mancante');
  const unknown = cols.filter((c) => !processKeys.has(c));
  if (unknown.length > 0) throw new HttpError(400, `Grandezze sconosciute: ${unknown.join(', ')}`);
  const { from, to } = span(url, 24 * 3600);

  if (to - from > RAW_SERIES_MAX_SEC) return { ...seriesHourly(deps.db, cols, from, to), resolution: 'hour' };

  const raw = seriesRaw(deps.db, 'process', cols, from, to);
  const last = raw.ts.at(-1) ?? -Infinity;
  for (const row of deps.store.pendingRows('process')) {
    if (row.ts < from || row.ts >= to || row.ts <= last) continue;
    raw.ts.push(row.ts);
    for (const c of cols) raw.values[c]!.push(row.values[c] ?? null);
  }
  return { ...raw, resolution: 'raw' };
}

function addNote(deps: WebDeps, body: unknown) {
  const { text, ts } = (body ?? {}) as { text?: unknown; ts?: unknown };
  if (typeof text !== 'string' || text.trim() === '') throw new HttpError(400, 'Testo della nota mancante');
  if (text.length > MAX_NOTE_LENGTH) throw new HttpError(400, `Nota troppo lunga (massimo ${MAX_NOTE_LENGTH} caratteri)`);
  const current = deps.timeKeeper.toUnix(deps.timeKeeper.stamp());
  if (current === null) throw new HttpError(503, 'Ora del sistema non ancora sincronizzata');
  let when: UnixSeconds = current;
  if (ts !== undefined) {
    if (typeof ts !== 'number' || !Number.isInteger(ts) || ts > current + 60 || ts < current - 30 * 24 * 3600) {
      throw new HttpError(400, 'Orario della nota non valido (al massimo 30 giorni fa, non nel futuro)');
    }
    when = ts;
  }
  const id = insertEvent(deps.db, 'note', when, { text: text.trim() });
  return { id, ts: when };
}

/** A plug's power for the charts: each reading up to two days, averages per quarter beyond. */
function powerSeries(rows: readonly PlugRow[], spanSec: number): { resolution: 'raw' | 'quarter'; ts: UnixSeconds[]; powerW: number[] } {
  if (spanSec <= RAW_SERIES_MAX_SEC) return { resolution: 'raw', ts: rows.map((r) => r.ts), powerW: rows.map((r) => r.powerW) };
  const { ts, avgW } = quarterAverages(rows);
  return { resolution: 'quarter', ts, powerW: avgW };
}

/** The local midnights that start the days of [from, end), the first at or before `from`. */
const dayStarts = (from: UnixSeconds, end: UnixSeconds): UnixSeconds[] => [midnightAtOrBefore(from), ...localMidnights(from, end)].filter((m) => m < end);

const BUCKETS: readonly Bucket[] = ['quarter', 'hour', 'day', 'month'];

function energyDeps(deps: WebDeps, solar: SolarSync): EnergyDeps {
  return {
    db: deps.db,
    waterHeater: Boolean(deps.plugs?.dhw),
    radiator: Boolean(deps.plugs?.radiator),
    ...(solar.gridCorrection ? { gridCorrection: solar.gridCorrection } : {}),
    ...(deps.tariff ? { tariff: deps.tariff } : {}),
  };
}

const CLIENT_ERRORS_PER_MINUTE = 20;
let clientErrors = { minute: 0, count: 0 };

function clientError(deps: WebDeps, req: IncomingMessage, body: unknown): { ok: boolean } {
  const minute = Math.floor(Date.now() / 60_000);
  if (clientErrors.minute !== minute) clientErrors = { minute, count: 0 };
  if (++clientErrors.count > CLIENT_ERRORS_PER_MINUTE) return { ok: false };
  const b = (body ?? {}) as Record<string, unknown>;
  const text = (key: string, max: number) => (typeof b[key] === 'string' ? (b[key] as string).slice(0, max) : undefined);
  deps.log('warn', 'dashboard error in the browser', {
    message: text('message', 300),
    source: text('source', 200),
    stack: text('stack', 1500),
    href: text('href', 200),
    started: b['started'] === true,
    userAgent: String(req.headers['user-agent'] ?? '').slice(0, 200),
    remote: isRemote(req),
  });
  return { ok: true };
}

function requireSolar(deps: WebDeps): SolarSync {
  if (!deps.solar) throw new HttpError(404, 'Fotovoltaico non configurato');
  return deps.solar;
}

function midnightAtOrBefore(ts: UnixSeconds): UnixSeconds {
  const [y, m, d] = localDate(ts).split('-').map(Number) as [number, number, number];
  return localToUtc(y, m, d, 0, HOME_TIME_ZONE);
}

function nowSec(): UnixSeconds {
  return Math.floor(Date.now() / 1000);
}

function htmlPage(status: number, title: string, text: string): RawResponse {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return new RawResponse(
    status,
    { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    `<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>` +
      `<body style="font-family:system-ui;max-width:40em;margin:3em auto;padding:0 1em"><h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="/">Torna alla dashboard</a></p></body></html>`,
  );
}

/** `from`/`to` in Unix seconds; defaults to the last `defaultSec` seconds. */
function span(url: URL, defaultSec: number): { from: UnixSeconds; to: UnixSeconds } {
  const nowSec = Math.floor(Date.now() / 1000);
  const to = intParam(url, 'to') ?? nowSec + 60;
  const from = intParam(url, 'from') ?? to - defaultSec;
  if (from >= to) throw new HttpError(400, 'Intervallo vuoto: from deve precedere to');
  if (to - from > MAX_SPAN_SEC) throw new HttpError(400, 'Intervallo troppo lungo');
  return { from, to };
}

function intParam(url: URL, name: string): number | undefined {
  const raw = url.searchParams.get(name);
  if (raw === null) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new HttpError(400, `Parametro ${name} non valido`);
  return value;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 4096) throw new HttpError(413, 'Richiesta troppo grande');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON non valido');
  }
}

const MAX_BOOST_MIN = 120;

function requireRadiatorControl(deps: WebDeps): RadiatorController {
  if (!deps.radiatorControl) throw new HttpError(404, 'Routine del termosifone non disponibile (RADIATOR_CONTROL)');
  return deps.radiatorControl;
}

const HUE_SILENT = (): string => 'Il Bridge Hue non risponde';
const tahomaSilent = (err: unknown): string =>
  err instanceof TahomaError && err.kind === 'token' ? "Il TaHoma non accetta più il token: va rigenerato nell'app TaHoma" : err instanceof TahomaError && err.kind === 'refused' ? 'Il TaHoma non ha accettato la richiesta' : 'Il TaHoma non risponde';

/** What a box of the home (Hue bridge, TaHoma) answers, or a 502: the page says what is wrong, and the log why. */
async function homeAnswer<T>(deps: WebDeps, work: Promise<T>, say: (err: unknown) => string): Promise<T> {
  try {
    return await work;
  } catch (err) {
    const message = say(err);
    deps.log('warn', 'home device not read or not switched', { message, error: (err as Error).message });
    throw new HttpError(502, message);
  }
}

/**
 * The body of a request that changes what the app does (the routines, the lights, the shutters): JSON from the
 * dashboard itself. A page of another site can send a form or a beacon (text/plain) without asking,
 * not a JSON request: so that one cannot switch or move anything in the home.
 */
async function readCommand(req: IncomingMessage): Promise<unknown> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Serve una richiesta JSON');
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Richiesta da un altro sito');
  return readJson(req);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function serveStatic(staticDir: string, pathname: string, res: ServerResponse): void {
  const root = resolve(staticDir);
  const file = resolve(join(root, normalize(pathname === '/' ? '/index.html' : decodeURIComponent(pathname))));
  if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) throw new HttpError(404, 'Non trovato');
  res.writeHead(200, { 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
  createReadStream(file).pipe(res);
}
