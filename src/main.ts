import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalog } from '../catalog.ts';
import { Acquisition } from './acquisition/acquisition.ts';
import { BusMonitor } from './acquisition/bus-monitor.ts';
import { Poller } from './acquisition/poller.ts';
import { syncCheck, TimeKeeper } from './acquisition/time-keeper.ts';
import { metricsOf, validateCatalog } from './catalog/types.ts';
import { isFakePyronix, loadConfig } from './config.ts';
import { ClockSync, EbusctlClockWriter } from './control/clock-sync.ts';
import { EbusctlHeatingWriter, ModulationTest } from './control/modulation-test.ts';
import { EbusctlZoneModeWriter, RestartTest } from './control/restart-test.ts';
import { EbusdClient } from './ebusd/client.ts';
import { Jobs } from './jobs/runner.ts';
import { consoleLogger as log } from './log.ts';
import { Heartbeat } from './monitor/heartbeat.ts';
import { createNotifier } from './notify/notifier.ts';
import { TokenFile } from './solaredge/client.ts';
import { ChargingTagger } from './solaredge/charging.ts';
import { SolarSync } from './solaredge/sync.ts';
import { switchPlug } from './tuya/plug.ts';
import { DHW_DEVICE, PlugReader, RADIATOR_DEVICE, RECIRC_DEVICE } from './tuya/reader.ts';
import { RecircAlert } from './tuya/recirc-alert.ts';
import { PowerStrip } from './tuya/strip.ts';
import { HueMotion } from './hue/motion.ts';
import { HueTemperature } from './hue/temperature.ts';
import { RecircInputs } from './recirc/inputs.ts';
import { AwaySwitch } from './control/away.ts';
import { PresenceQuestion } from './control/presence-question.ts';
import { OutletGuard } from './control/outlet-guard.ts';
import { HomeLights } from './control/lights.ts';
import { RadiatorController } from './control/radiator.ts';
import { AlarmControl } from './control/alarm.ts';
import { VoiceControl } from './control/voice.ts';
import { HomeShutters } from './control/shutters.ts';
import { HomeAlarm } from './pyronix/alarm.ts';
import { TahomaWatch } from './tahoma/watch.ts';
import { RecircController } from './control/recirc.ts';
import { lastMotion, storeMotion } from './recirc/store.ts';
import { readShelly } from './shelly/meter.ts';
import { shellyOff, shellyOn } from './shelly/switch.ts';
import { openDb } from './store/db.ts';
import { Store } from './store/store.ts';
import { AccessVerifier } from './web/access-jwt.ts';
import { TariffSource } from './tariff/arera.ts';
import { createWebServer } from './web/server.ts';

const config = loadConfig();
validateCatalog(catalog);

mkdirSync(dirname(config.dbPath), { recursive: true });
const db = openDb(config.dbPath);
const timeKeeper = new TimeKeeper(syncCheck(config.timeSyncFile));
const store = new Store(db, catalog, timeKeeper, { maxPendingSec: config.maxPendingSec });
const ebusd = new EbusdClient(config.ebusdUrl, config.ebusdTimeoutMs);
const poller = new Poller(ebusd, catalog, timeKeeper, { retryDelayMs: config.busRetryDelaySec * 1000 });
const acquisition = new Acquisition(
  { poller, store, bus: new BusMonitor(config.busDownThreshold), timeKeeper, log },
  config,
);
const notifier = createNotifier(config.mail, log);
const heartbeat = new Heartbeat(
  { systemUrl: config.healthcheckSystemUrl, busUrl: config.healthcheckBusUrl, outageNoticeSec: 3600 },
  notifier,
  log,
);
const solar = config.solarEdge
  ? new SolarSync({ db, tokens: new TokenFile(config.solarEdge.tokenFile), notifier, log, config: config.solarEdge })
  : undefined;
const charging = solar && config.charging ? new ChargingTagger(db, config.charging, config.solarEdge?.gridCorrection) : undefined;
const tariff = config.tariff ? new TariffSource(db, config.tariff, { resident: config.resident, arera: Boolean(config.regulatedFromArera) }) : undefined;
const recircInputs = config.recirc ? new RecircInputs(db, config.recirc, log) : undefined;
const bathTemp = config.hue ? new HueTemperature(db, config.hue, log) : undefined;
const strip = config.strip ? new PowerStrip(config.strip) : undefined;
const pumpOnStrip = strip?.meter('recirc');
const dhwMeter = strip?.meter('dhw') ?? config.plugs.dhw;
const recircMeter = pumpOnStrip ?? config.plugs.recirc;
const plugs = {
  ...(dhwMeter ? { dhw: new PlugReader(db, DHW_DEVICE, dhwMeter, log) } : {}),
  ...(recircMeter ? { recirc: new PlugReader(db, RECIRC_DEVICE, recircMeter, log) } : {}),
  ...(config.plugs.radiator ? { radiator: new PlugReader(db, RADIATOR_DEVICE, config.plugs.radiator, log) } : {}),
};
// The recirculation routine (RECIRC_CONTROL=on): idle until turned on in the dashboard.
const pumpPlug = config.plugs.recirc;
const switchPump =
  strip && pumpOnStrip ? (on: boolean, now: number) => strip.switchPump(on, now) : pumpPlug ? (on: boolean, now: number) => switchPlug(pumpPlug, on, now) : undefined;
const recircControl =
  config.recircControl && recircInputs && plugs.recirc && switchPump
    ? new RecircController({
        db,
        switchPump,
        reader: plugs.recirc,
        motionStreaming: () => recircInputs.status().motion?.streaming ?? false,
        notifier,
        log,
      })
    : undefined;
if (recircControl && recircInputs) {
  recircInputs.onReading = (ts, temp) => void recircControl.reading(ts, temp);
  recircInputs.onMotion = (ts) => void recircControl.motion(ts);
}

// The electric radiator's routine (RADIATOR_CONTROL=on): idle until turned on in the dashboard.
const away = strip && config.strip?.awayOutlet !== undefined ? new AwaySwitch({ db, strip, lastMotion: () => lastMotion(db), log }) : undefined;
const radiatorShelly = config.plugs.radiator;
const radiatorControl =
  config.radiatorControl && radiatorShelly && plugs.radiator && bathTemp
    ? new RadiatorController({
        db,
        on: () => shellyOn(radiatorShelly),
        off: () => shellyOff(radiatorShelly),
        isOn: async () => (await readShelly(radiatorShelly)).on === true,
        reader: plugs.radiator,
        room: () => bathTemp.status(),
        lastMotion: () => lastMotion(db),
        ...(away ? { away } : {}),
        notifier,
        log,
      })
    : undefined;
const question =
  config.presenceQuestion && away && radiatorControl ? new PresenceQuestion({ db, radiator: radiatorControl, away, lastMotion: () => lastMotion(db), log }) : undefined;
// Its motion comes with the recirculation's inputs; without them, the sensor is followed for the radiator alone.
const radiatorMotion =
  radiatorControl && config.hue && !config.recirc?.hue ? new HueMotion(config.hue, () => storeMotion(db, Math.floor(Date.now() / 1000)), log) : undefined;

// The home's lights, in the dashboard: shown with the Hue bridge, switched only with HUE_LIGHTS_CONTROL=on.
const lights = config.hue ? new HomeLights(config.hue, config.lightsControl, log) : undefined;
// The RTS shutters of a TaHoma, next to them: moved only with TAHOMA_SHUTTERS_CONTROL=on.
const shutters = config.tahoma ? new HomeShutters(db, config.tahoma, config.shuttersControl, log) : undefined;
// The alarm, read through PyronixCloud when a person asks; its areas are set and unset only with PYRONIX_AREAS_CONTROL=on,
// and the gate's button is pressed only with PYRONIX_GATE_OUTPUT.
const alarm = config.pyronix ? new HomeAlarm(config.pyronix, log) : undefined;
const alarmPowers = { areas: config.alarmAreasControl, gate: config.alarmGateOutput };
const alarmControl = alarm && (alarmPowers.areas || alarmPowers.gate !== null) ? new AlarmControl(alarm, alarmPowers, log) : undefined;
// The gate and one area also by voice, with VOICE_TOKEN: asked by the bridge of voice/, a process of its own.
const voice = alarm && alarmControl && config.voice ? { token: config.voice.token, control: new VoiceControl({ alarm, control: alarmControl, powers: { gate: config.voice.gate, area: config.voice.area }, notifier, log }) } : undefined;

const jobs = new Jobs({
  db,
  store,
  acquisition,
  timeKeeper,
  notifier,
  heartbeat,
  config,
  log,
  processKeys: metricsOf(catalog, 'process').map(([k]) => k),
  ...(solar ? { solar } : {}),
  ...(charging ? { charging } : {}),
  ...(tariff ? { tariff } : {}),
  plugs: Object.values(plugs),
  ...(bathTemp ? { bathTemp } : {}),
  ...(config.tahoma ? { tahomaWatch: new TahomaWatch(db, config.tahoma, notifier, log) } : {}),
  ...(plugs.recirc ? { recircAlert: new RecircAlert(db, notifier, log) } : {}),
  ...(config.dhwOutletGuard && strip && plugs.dhw ? { outletGuard: new OutletGuard({ db, reader: plugs.dhw, strip, notifier, log }) } : {}),
  ...(config.clockSync.enabled
    ? {
        clockSync: new ClockSync({
          db,
          ebusd,
          writer: new EbusctlClockWriter(config.clockSync.ebusctlHost, config.clockSync.ebusctlPort),
          notifier,
          log,
        }),
      }
    : {}),
  ...(config.restartTest.enabled
    ? {
        restartTest: new RestartTest({
          db,
          ebusd,
          writer: new EbusctlZoneModeWriter(config.clockSync.ebusctlHost, config.clockSync.ebusctlPort),
          notifier,
          log,
        }),
      }
    : {}),
  ...(config.modulationTest.enabled
    ? {
        modulationTest: new ModulationTest({
          db,
          ebusd,
          writer: new EbusctlHeatingWriter(config.clockSync.ebusctlHost, config.clockSync.ebusctlPort),
          notifier,
          log,
        }),
      }
    : {}),
});

const staticDir = fileURLToPath(new URL('../web/dist', import.meta.url));
const server = createWebServer({
  db,
  store,
  acquisition,
  catalog,
  timeKeeper,
  staticDir,
  log,
  ...(config.remoteAuth ? { remoteAuth: config.remoteAuth } : {}),
  ...(config.access ? { access: new AccessVerifier(config.access.teamDomain, config.access.aud) } : {}),
  ...(config.watchAccess ? { watchAccess: new AccessVerifier(config.watchAccess.teamDomain, config.watchAccess.aud) } : {}),
  ...(solar ? { solar } : {}),
  ...(config.charging ? { cars: config.charging.cars.map((c) => c.name) } : {}),
  ...(tariff ? { tariff } : {}),
  plugs,
  ...(bathTemp ? { bathTemp } : {}),
  ...(recircInputs ? { recirc: recircInputs } : {}),
  ...(recircControl ? { recircControl } : {}),
  ...(radiatorControl ? { radiatorControl } : {}),
  ...(lights ? { lights } : {}),
  ...(shutters ? { shutters } : {}),
  ...(alarm ? { alarm, alarmWithoutLogin: isFakePyronix(config.pyronix!.url), alarmOnWatch: config.alarmOnWatch } : {}),
  ...(alarmControl ? { alarmControl } : {}),
  ...(voice ? { voice } : {}),
  ...(away ? { away } : {}),
  ...(question ? { question } : {}),
});

acquisition.start();
recircInputs?.start();
const recircTimer = recircControl ? setInterval(() => void recircControl.tick(Math.floor(Date.now() / 1000)), 5000) : undefined;
radiatorMotion?.start();
const radiatorTimer = radiatorControl
  ? setInterval(() => {
      const now = Math.floor(Date.now() / 1000);
      away?.check(now).catch((err: Error) => log('error', 'away switch check failed', { error: err.message }));
      void radiatorControl
        .tick(now)
        .then(() => question?.tick(now))
        .catch((err: Error) => log('error', 'radiator check failed', { error: err.message }));
    }, 10_000)
  : undefined;
jobs.start();
server.listen(config.httpPort, () =>
  log('info', 'pdc-monitor started', {
    ebusdUrl: config.ebusdUrl,
    dbPath: config.dbPath,
    httpPort: config.httpPort,
    clockSynced: timeKeeper.synced(),
    email: config.mail ? 'resend' : 'log only',
    healthchecks: Boolean(config.healthcheckSystemUrl),
    controllerClockSync: config.clockSync.enabled,
    restartTest: config.restartTest.enabled,
    modulationTest: config.modulationTest.enabled,
    solarEdge: Boolean(solar),
    cars: charging ? config.charging!.cars.map((c) => c.name).join('+') : 'none',
    tariff: config.tariff ? (config.regulatedFromArera ? 'on, regulated charges from ARERA' : 'on') : 'off',
    offersScan: config.offers && config.tariff && solar ? 'friday 07:30' : 'off',
    plugs: Object.keys(plugs).join('+') || 'none',
    dhwOutletGuard: config.dhwOutletGuard,
    bathTemp: config.hue ? 'hue' : 'off',
    radiatorControl: radiatorControl ? (radiatorControl.getSettings().enabled ? 'on' : 'off in the dashboard') : 'off',
    lights: lights ? (lights.control ? 'hue, control on' : 'hue, shown only') : 'off',
    shutters: shutters ? (shutters.control ? 'tahoma, control on' : 'tahoma, listed only') : 'off',
    alarm: alarm ? `pyronix, ${alarmControl ? `commands: ${[alarmPowers.areas && 'areas', alarmPowers.gate !== null && 'gate'].filter(Boolean).join('+')}${config.alarmOnWatch ? ', also from the watch' : ''}` : 'read only'}` : 'off',
    voice: config.voice ? [config.voice.gate && 'gate', config.voice.area !== null && `area ${config.voice.area}`].filter(Boolean).join('+') : 'off',
    awaySwitch: away ? `outlet ${config.strip!.awayOutlet}` : 'none',
    presenceQuestion: Boolean(question),
    recirc: config.recirc ? `probe ${config.recirc.probeTopic}${config.recirc.hue ? ', motion from hue' : ''}${recircControl ? `, control ${recircControl.getSettings().enabled ? 'on' : 'off in the dashboard'}` : ''}` : 'off',
    watch: Boolean(config.watchAccess),
    remoteAccess: [config.access ? 'cloudflare-access' : '', config.remoteAuth ? 'password' : ''].filter(Boolean).join('+') || 'refused',
  }),
);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log('info', 'stopping', { signal });
  jobs.stop();
  if (recircTimer) clearInterval(recircTimer);
  if (radiatorTimer) clearInterval(radiatorTimer);
  await recircControl?.shutdown(Math.floor(Date.now() / 1000));
  await radiatorControl?.shutdown(Math.floor(Date.now() / 1000));
  radiatorMotion?.stop();
  recircInputs?.stop();
  alarm?.close();
  server.close();
  await acquisition.stop();
  db.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
