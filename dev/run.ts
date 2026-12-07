/**
 * `npm run dev`: the app against a simulated heat pump, with a dashboard on http://localhost:3000.
 * - a fake ebusd on port 8099 serves the simulator values under the catalog message names;
 * - on first start, 7 days of synthetic history are written to ./data/dev.db, with the retuning
 *   of 10 November (curve 0.4 → 0.2, setpoint 19.5 → 17.5) four days ago.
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
import { openDb, transaction } from '../src/store/db.ts';
import { insertEvent } from '../src/store/queries.ts';
import { Store } from '../src/store/store.ts';
import { FakeEbusd } from '../test/support/fake-ebusd.ts';
import { counterValues, NEW_PARAMS, OLD_PARAMS, outdoorTemp, paramsAt, processValues, type SimParams } from './simulator.ts';

const FAKE_PORT = 8099;
const HISTORY_DAYS = 7;
process.env['EBUSD_URL'] ??= `http://127.0.0.1:${FAKE_PORT}`;
process.env['DB_PATH'] ??= './data/dev.db';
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
await startFakeEbusd();
await import('../src/main.ts');
