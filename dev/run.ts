/**
 * `npm run dev`: the app against a simulated heat pump, with a dashboard on http://localhost:3000.
 * - a fake ebusd on port 8099 serves the simulator values under the catalog message names;
 * - on first start, 7 days of synthetic history are written to ./data/dev.db, with the retuning
 *   of 10 November (curve 0.4 → 0.2, setpoint 19.5 → 17.5) four days ago.
 * - a synthetic photovoltaic system (SolarEdge table) over the same days; with fake credentials
 *   and no token the app never calls SolarEdge, it only shows that the link is not authorized.
 * - fake water-heater and recirculation-pump plugs (Tuya protocol) on ports 8098 and 8097, with 7 days
 *   of minute readings; the pump is stuck on for 40 minutes once, to show the alert;
 * - a fake Shelly with the electric radiator on port 8096, with the same 7 days; its routine can be turned
 *   on in the dashboard, and from its first command the radiator and the bathroom follow it;
 * - a fake Hue bridge with the bathroom's sensor on port 8095, with the same 7 days of temperatures, and a
 *   few lamps in three rooms that can be switched in the dashboard (Casa);
 * - a fake TaHoma with three RTS shutters on port 8094, next to the lamps;
 * - a fake PyronixCloud with an alarm panel on port 8093, whose window opens and closes every 20 seconds.
 * Delete ./data/dev.db to regenerate the history.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { catalog } from '../catalog.ts';
import { TimeKeeper } from '../src/acquisition/time-keeper.ts';
import { metricsOf, type MetricDef } from '../src/catalog/types.ts';
import { localDate } from '../src/analytics/time.ts';
import { runAnalysis } from '../src/jobs/analysis.ts';
import { runHourlyAggregation } from '../src/jobs/hourly.ts';
import { runHourTotals } from '../src/report/period.ts';
import { buildDailyReport } from '../src/report/build.ts';
import { storeWeather } from '../src/weather/open-meteo.ts';
import { storeQuarters } from '../src/solaredge/sync.ts';
import { DHW_DEVICE, RADIATOR_DEVICE, RECIRC_DEVICE, storePlugReading } from '../src/tuya/reader.ts';
import { storeBathTemp } from '../src/hue/temperature.ts';
import { storeMotion, storePipeTemp } from '../src/recirc/store.ts';
import { FakeHue } from '../test/support/fake-hue.ts';
import { FakePyronix } from '../test/support/fake-pyronix.ts';
import { FakeTahoma } from '../test/support/fake-tahoma.ts';
import { FakeShelly } from '../test/support/fake-shelly.ts';
import { FakeTuyaPlug } from '../test/support/fake-tuya.ts';
import { openDb, transaction } from '../src/store/db.ts';
import { insertEvent } from '../src/store/queries.ts';
import { Store } from '../src/store/store.ts';
import { FakeEbusd } from '../test/support/fake-ebusd.ts';
import { counterValues, NEW_PARAMS, OLD_PARAMS, outdoorTemp, paramsAt, processValues, type SimParams } from './simulator.ts';

const FAKE_PORT = 8099;
const HISTORY_DAYS = 7;
process.env['EBUSD_URL'] ??= `http://127.0.0.1:${FAKE_PORT}`;
process.env['DB_PATH'] ??= './data/dev.db';
process.env['SOLAREDGE_CLIENT_ID'] ??= 'dev';
process.env['SOLAREDGE_CLIENT_SECRET'] ??= 'dev';
process.env['SOLAREDGE_SITE_ID'] ??= '0';
// An invented tariff with round prices, priced by band, for the "Spesa elettrica" section.
const DEV_TARIFF: Record<string, string> = {
  TARIFF_ENERGY_EUR_KWH: '0.12/0.11/0.10',
  TARIFF_DISPATCH_EUR_KWH: '0.015',
  TARIFF_SUPPLY_EUR_YEAR: '72',
  TARIFF_NETWORK_EUR_KWH: '0.015',
  TARIFF_NETWORK_EUR_YEAR: '23',
  TARIFF_NETWORK_EUR_KW_YEAR: '24',
  TARIFF_POWER_KW: '4.5',
  TARIFF_SYSTEM_EUR_KWH: '0.03',
  TARIFF_EXCISE_EUR_KWH: '0.0227',
  TARIFF_EXPORT_EUR_KWH: '0.10',
};
for (const [name, value] of Object.entries(DEV_TARIFF)) process.env[name] ??= value;
const FAKE_PLUG_PORT = 8098;
const FAKE_PUMP_PORT = 8097;
const FAKE_SHELLY_PORT = 8096;
const FAKE_HUE_PORT = 8095;
const fakePlug = new FakeTuyaPlug();
const fakePump = new FakeTuyaPlug('fedcba9876543210', 'bf00000000000000000def');
process.env['TUYA_DHW_HOST'] ??= '127.0.0.1';
process.env['TUYA_DHW_PORT'] ??= String(FAKE_PLUG_PORT);
process.env['TUYA_DHW_ID'] ??= fakePlug.deviceId;
process.env['TUYA_DHW_KEY'] ??= fakePlug.key.toString();
process.env['TUYA_RECIRC_HOST'] ??= '127.0.0.1';
process.env['TUYA_RECIRC_PORT'] ??= String(FAKE_PUMP_PORT);
process.env['TUYA_RECIRC_ID'] ??= fakePump.deviceId;
process.env['TUYA_RECIRC_KEY'] ??= fakePump.key.toString();
const fakeShelly = new FakeShelly();
// Only the fake one may be switched.
if (process.env['SHELLY_RADIATOR_HOST'] === undefined) process.env['RADIATOR_CONTROL'] ??= 'on';
process.env['SHELLY_RADIATOR_HOST'] ??= '127.0.0.1';
process.env['SHELLY_RADIATOR_PORT'] ??= String(FAKE_SHELLY_PORT);
const fakeHue = new FakeHue();
if (process.env['HUE_BRIDGE'] === undefined) process.env['HUE_LIGHTS_CONTROL'] ??= 'on';
process.env['HUE_BRIDGE'] ??= `http://127.0.0.1:${FAKE_HUE_PORT}`;
process.env['HUE_KEY'] ??= fakeHue.key;
const FAKE_TAHOMA_PORT = 8094;
const fakeTahoma = new FakeTahoma();
if (process.env['TAHOMA_HOST'] === undefined) {
  process.env['TAHOMA_HOST'] = `http://127.0.0.1:${FAKE_TAHOMA_PORT}`;
  process.env['TAHOMA_TOKEN'] = fakeTahoma.token;
  process.env['TAHOMA_SHUTTERS_CONTROL'] ??= 'on';
}
const FAKE_PYRONIX_PORT = 8093;
const fakePyronix = new FakePyronix();
if (process.env['PYRONIX_SYSTEM_ID'] === undefined) {
  process.env['PYRONIX_URL'] = `ws://127.0.0.1:${FAKE_PYRONIX_PORT}`;
  process.env['PYRONIX_SYSTEM_ID'] = fakePyronix.systemId;
  process.env['PYRONIX_APP_PASSWORD'] = fakePyronix.appPassword;
  process.env['PYRONIX_USER_CODE'] = fakePyronix.userCode;
  process.env['PYRONIX_AREAS_CONTROL'] ??= 'on';
  process.env['PYRONIX_GATE_OUTPUT'] ??= '0';
}
const dbPath = process.env['DB_PATH'];

const now = Math.floor(Date.now() / 1000);
const origin = now - HISTORY_DAYS * 86_400;
const changeAt = now - 4 * 86_400;

function seedHistory(): void {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = openDb(dbPath);
  new Store(db, catalog, new TimeKeeper(() => true), { maxPendingSec: 60 }); // creates the columns
  const processKeys = metricsOf(catalog, 'process').map(([k]) => k);
  const counterKeys = metricsOf(catalog, 'counter').map(([k]) => k);
  const insertProcess = db.prepare(`INSERT INTO process (ts${processKeys.map((k) => `, "${k}"`).join('')}) VALUES (?${', ?'.repeat(processKeys.length)})`);
  const insertCounter = db.prepare(`INSERT INTO counters (ts${counterKeys.map((k) => `, "${k}"`).join('')}) VALUES (?${', ?'.repeat(counterKeys.length)})`);
  const start = Math.floor(origin / 60) * 60;
  const end = Math.floor(now / 60) * 60 - 60;

  transaction(db, () => {
    for (let t = start; t < end; t += 60) {
      // A 20-minute hole on day 2, to show how gaps look.
      if (t > start + 2 * 86_400 && t < start + 2 * 86_400 + 1200) continue;
      const v = processValues(t, paramsAt(t, changeAt));
      insertProcess.run(t, ...processKeys.map((k) => v[k] ?? null));
      if (t % 900 === 0) {
        const c = counterValues(t, now);
        insertCounter.run(t, ...counterKeys.map((k) => c[k] ?? null));
      }
    }
    for (const [key, value] of Object.entries(OLD_PARAMS)) insertEvent(db, 'setting_baseline', start, { key, value });
    for (const [key, to] of Object.entries(NEW_PARAMS) as [keyof SimParams, number][]) {
      if (OLD_PARAMS[key] !== to) insertEvent(db, 'setting_change', changeAt, { key, from: OLD_PARAMS[key], to });
    }
    insertEvent(db, 'bus_down', start + 2 * 86_400, { failedRounds: 20, simulated: true }, start + 2 * 86_400 + 1200);
    insertEvent(db, 'note', changeAt + 3600, { text: 'Esempio di nota: nuova taratura (curva 0.2, setpoint 17,5)' });
  });
  const hours = runHourlyAggregation(db, processKeys, now);
  // Hourly "Open-Meteo" temperatures: the simulated outdoor temperature, 0.5 °C warmer than the sensor.
  storeWeather(db, Array.from({ length: HISTORY_DAYS * 24 }, (_, h) => {
    const ts = Math.floor(origin / 3600) * 3600 + h * 3600;
    return { ts, temp: Math.round((outdoorTemp(ts) + 0.5) * 10) / 10 };
  }).filter((w) => w.ts <= now));
  const analysis = runAnalysis(db, now, NEW_PARAMS.outdoorShutdownTemp);
  runHourTotals(db, now);
  const dates = Array.from({ length: HISTORY_DAYS - 1 }, (_, i) => localDate(now - (HISTORY_DAYS - 2 - i) * 86_400));
  for (const date of dates) buildDailyReport(db, date);
  db.close();
  console.log(`Simulated history: ${HISTORY_DAYS} days in ${dbPath} (${hours} hourly aggregates, ${analysis.newCycles} cycles, ${dates.length} daily reports)`);
}

/**
 * Winter photovoltaic quarters: ~8 kWh of production on a clear day, house load = 0.6 kW base,
 * evening peak and the simulated heat pump, 10 kWh of batteries kept above a 10% reserve.
 */
function seedSolar(): void {
  const db = openDb(dbPath);
  if ((db.prepare('SELECT COUNT(*) AS n FROM solar').get() as { n: number }).n > 0) return db.close();
  const capacity = 10_000;
  let stored = capacity * 0.4;
  const quarters = [];
  for (let q = Math.floor(origin / 900) * 900; q < now - 900; q += 900) {
    const hour = (new Date(q * 1000).getHours() + new Date(q * 1000).getMinutes() / 60);
    const clear = 0.55 + 0.45 * Math.sin(Math.floor(q / 86_400) * 1.7) ** 2;
    const pvW = hour > 8 && hour < 16.5 ? 2600 * clear * Math.sin(((hour - 8) / 8.5) * Math.PI) : 0;
    const hpW = processValues(q, paramsAt(q, changeAt))['electricPower']! * 1000;
    const loadW = 600 + (hour >= 19 && hour < 22 ? 900 : 0) + (hour >= 12 && hour < 13 ? 700 : 0) + hpW;
    let batteryW = pvW - loadW; // > 0 charges, < 0 discharges
    batteryW = batteryW > 0 ? Math.min(batteryW, 5000, ((capacity - stored) * 4)) : Math.max(batteryW, -5000, -((stored - capacity * 0.1) * 4));
    stored += batteryW / 4;
    const gridW = loadW - pvW + batteryW; // > 0 import, < 0 export
    const wh = (w: number) => Math.round(w / 4);
    quarters.push({
      ts: q,
      pvWh: wh(pvW),
      importWh: wh(Math.max(gridW, 0)),
      exportWh: wh(Math.max(-gridW, 0)),
      chargeWh: wh(Math.max(batteryW, 0)),
      dischargeWh: wh(Math.max(-batteryW, 0)),
      batteryWh: Math.round(stored),
      batterySoe: stored / capacity,
    });
  }
  storeQuarters(db, quarters);
  db.close();
  console.log(`Simulated photovoltaic: ${quarters.length} quarters`);
}

/**
 * Simulated water heater: two 50-minute compressor cycles a day (07:00 and 13:30) at ~480 W,
 * 2 W in standby, and on Sundays the anti-legionella run with the 1.5 kW heater for 40 minutes.
 */
function waterHeaterW(ts: number): number {
  const d = new Date(ts * 1000);
  const minute = d.getHours() * 60 + d.getMinutes();
  const inRun = (start: number, length: number) => minute >= start && minute < start + length;
  if (d.getDay() === 0 && inRun(14 * 60 + 20, 40)) return 1980 + Math.sin(ts) * 20;
  if (inRun(7 * 60, 50) || inRun(13 * 60 + 30, 50)) return 470 + ((minute % 50) / 50) * 40;
  return 2.1;
}

/** Simulated recirculation pump: 5 minutes at 11 W at a few times of day; stuck on for 40 minutes on day 2. */
function pumpW(ts: number): number {
  if (ts >= origin + 86_400 + 9 * 3600 && ts < origin + 86_400 + 9 * 3600 + 2400) return 11;
  const d = new Date(ts * 1000);
  const minute = d.getHours() * 60 + d.getMinutes();
  return [7 * 60 + 10, 8 * 60 + 25, 12 * 60 + 40, 19 * 60 + 5, 21 * 60 + 50].some((s) => minute >= s && minute < s + 5) ? 11 : 0;
}

/** Simulated electric radiator: on from 6:30 to 8:30 and from 19:00 to 22:00, its thermostat heating 17 minutes in 40 at 500 W. */
const radiatorOn = (ts: number): boolean => {
  const d = new Date(ts * 1000);
  const minute = d.getHours() * 60 + d.getMinutes();
  return (minute >= 390 && minute < 510) || (minute >= 1140 && minute < 1320);
};
const radiatorW = (ts: number): number => (!radiatorOn(ts) ? 0 : Math.floor(ts / 60) % 40 < 17 ? 500 : 1.8);

/** Simulated bathroom: 19.4 °C, towards 21.8 °C while the radiator is on, back in a few hours after it. */
function bathTempAt(ts: number): number {
  let temp = 19.4;
  // Half a day before `ts` is enough to forget the start.
  for (let t = ts - 43_200; t < ts; t += 300) temp += ((radiatorOn(t) ? 21.8 : 19.4) - temp) * (radiatorOn(t) ? 0.08 : 0.03);
  return Math.round(temp * 10) / 10;
}

function seedBathTemp(): void {
  const db = openDb(dbPath);
  if (db.prepare('SELECT 1 FROM bath_temp LIMIT 1').get()) return db.close();
  transaction(db, () => {
    for (let t = Math.floor(origin / 300) * 300; t < now; t += 300) storeBathTemp(db, t, bathTempAt(t));
  });
  db.close();
}

function seedRadiator(): void {
  const db = openDb(dbPath);
  if (db.prepare('SELECT 1 FROM plug WHERE device = ? LIMIT 1').get(RADIATOR_DEVICE)) return db.close();
  transaction(db, () => {
    for (let t = Math.floor(origin / 60) * 60; t < now - 60; t += 60) storePlugReading(db, RADIATOR_DEVICE, t, { powerW: radiatorW(t), voltageV: null, currentA: null });
  });
  db.close();
}

function seedWaterHeater(): void {
  const db = openDb(dbPath);
  if ((db.prepare('SELECT COUNT(*) AS n FROM plug').get() as { n: number }).n > 0) return db.close();
  transaction(db, () => {
    for (let t = Math.floor(origin / 60) * 60; t < now - 60; t += 60) {
      // A 25-minute hole on day 3: the plug out of WiFi reach.
      if (t > origin + 3 * 86_400 && t < origin + 3 * 86_400 + 1500) continue;
      const powerW = waterHeaterW(t);
      storePlugReading(db, DHW_DEVICE, t, { powerW, voltageV: 233, currentA: powerW / 233 });
      const pump = pumpW(t);
      storePlugReading(db, RECIRC_DEVICE, t, { powerW: pump, voltageV: 235, currentA: pump / 235 });
    }
  });
  db.close();
}

/**
 * The probe on the hot pipe and the bathroom motion, for the recirculation section and its preview: at
 * each run of the simulated pump the pipe dips, then rises to 38 °C after 3 minutes and cools 7 °C an
 * hour down to 18 °C; motion at each run's start and twice more within the hour after it.
 */
function seedRecircProbe(): void {
  const db = openDb(dbPath);
  if ((db.prepare('SELECT COUNT(*) AS n FROM pipe_temp').get() as { n: number }).n > 0) return db.close();
  transaction(db, () => {
    let warm = 20;
    let runStart: number | null = null;
    for (let t = Math.floor(origin / 30) * 30; t < now; t += 30) {
      const on = pumpW(t) > 0;
      if (on && runStart === null) {
        runStart = t;
        for (const after of [0, 1200, 2400]) if (t + after < now) storeMotion(db, t + after);
      }
      if (!on) runStart = null;
      const sinceStart = runStart === null ? Infinity : t - runStart;
      warm = sinceStart < 180 ? warm - 0.1 : sinceStart < 300 ? Math.min(38, warm + 6) : Math.max(18, warm - (7 * 30) / 3600);
      // The probe reports changes of 0.2 °C.
      storePipeTemp(db, t, Math.round(warm * 5) / 5);
    }
  });
  db.close();
}

async function startFakePlug(): Promise<void> {
  let bathTemp = bathTempAt(now);
  const update = () => {
    const t = Math.floor(Date.now() / 1000);
    const powerW = waterHeaterW(t);
    fakePlug.dps = { '18': Math.round((powerW / 233) * 1000), '19': Math.round(powerW * 10), '20': 2330 };
    const pump = pumpW(t);
    if (fakeShelly.requests.some((r) => r.includes('turn='))) {
      fakeShelly.powerW = fakeShelly.on ? 500 : 0;
      bathTemp += fakeShelly.on ? 0.05 : -0.01;
    } else {
      fakeShelly.on = radiatorOn(t);
      fakeShelly.powerW = radiatorW(t);
      bathTemp = bathTempAt(t);
    }
    fakeHue.temp = Math.round(bathTemp * 10) / 10;
    fakeHue.changed = new Date(t * 1000).toISOString();
    fakePump.dps = { '18': Math.round((pump / 235) * 1000), '19': Math.round(pump * 10), '20': 2350 };
  };
  update();
  setInterval(update, 10_000).unref();
  await fakePlug.start(FAKE_PLUG_PORT);
  await fakePump.start(FAKE_PUMP_PORT);
  await fakeShelly.start(FAKE_SHELLY_PORT);
  await fakeHue.start(FAKE_HUE_PORT);
  await fakeTahoma.start(FAKE_TAHOMA_PORT);
  fakePyronix.mayUnset.push(1);
  fakePyronix.exitMs = 10_000;
  await fakePyronix.start(FAKE_PYRONIX_PORT);
  setInterval(() => fakePyronix.move(1, fakePyronix.inputs[1]!.V === 0 ? 1 : 0), 20_000).unref();
  console.log(`Fake Hue bridge on 127.0.0.1:${FAKE_HUE_PORT}`);
  console.log(`Fake plugs on 127.0.0.1:${FAKE_PLUG_PORT} (water heater), :${FAKE_PUMP_PORT} (recirculation) and :${FAKE_SHELLY_PORT} (Shelly, electric radiator)`);
}

async function startFakeEbusd(): Promise<void> {
  const fake = new FakeEbusd();
  const update = () => {
    const t = Math.floor(Date.now() / 1000);
    const params = paramsAt(t, changeAt);
    const values: Record<string, number> = { ...processValues(t, params), ...counterValues(t, now), ...params };
    for (const [key, def] of Object.entries(catalog) as [string, MetricDef][]) {
      const value = values[key];
      if (value === undefined) continue;
      const states = def.states && Object.entries(def.states).find(([, code]) => code === value)?.[0];
      fake.set(def.source.circuit, def.source.message, { [def.source.field ?? 'value']: states ?? value });
    }
  };
  update();
  setInterval(update, 10_000).unref();
  await fake.start(FAKE_PORT);
  console.log(`Fake ebusd on http://127.0.0.1:${FAKE_PORT}`);
}

if (!existsSync(dbPath)) seedHistory();
seedSolar();
seedWaterHeater();
seedRadiator();
seedBathTemp();
seedRecircProbe();
await startFakePlug();
await startFakeEbusd();
await import('../src/main.ts');
