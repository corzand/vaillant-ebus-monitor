import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import type { Catalog } from '../../src/catalog/types.ts';
import { runAnalysis, runRetention } from '../../src/jobs/analysis.ts';
import { buildDailyReport } from '../../src/report/build.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';
import { Store } from '../../src/store/store.ts';

const CATALOG: Catalog = {
  compressorModulation: { group: 'process', label: 'Mod', unit: '%', source: { circuit: 'hmu', message: 'M' }, verified: true },
  electricPower: { group: 'process', label: 'P', unit: 'kW', source: { circuit: 'hmu', message: 'P' }, verified: true },
  flowTemp: { group: 'process', label: 'F', unit: '°C', source: { circuit: 'hmu', message: 'F' }, verified: true },
  flowSetpoint: { group: 'process', label: 'S', unit: '°C', source: { circuit: '700', message: 'S' }, verified: true },
  returnTemp: { group: 'process', label: 'R', unit: '°C', source: { circuit: 'hmu', message: 'R' }, verified: true },
  heaterOn: { group: 'process', label: 'H', unit: '', source: { circuit: 'hmu', message: 'H' }, verified: true },
  electricEnergyMonth: { group: 'counter', label: 'E', unit: 'kWh', source: { circuit: '700', message: 'E' }, verified: true },
};

const T0 = Date.UTC(2026, 10, 12, 6, 0) / 1000;

describe('runAnalysis', () => {
  let dir: string;
  let db: Db;
  const insert = (ts: number, on: boolean, extra: { returnTemp?: number; heaterOn?: number } = {}) =>
    db
      .prepare('INSERT INTO process (ts, compressorModulation, electricPower, flowTemp, returnTemp, heaterOn) VALUES (?, ?, ?, ?, ?, ?)')
      .run(ts, on ? 2 : 0, on ? 0.35 : 0, 25, extra.returnTemp ?? 21, extra.heaterOn ?? 0);
  /** Minute rows from `from` for `minutes`, compressor state from `on(minute)`. */
  const fill = (from: number, minutes: number, on: (m: number) => boolean, extra?: (m: number) => { returnTemp?: number; heaterOn?: number }) => {
    for (let m = 0; m < minutes; m++) insert(from + m * 60, on(m), extra?.(m));
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-analysis-'));
    db = openDb(join(dir, 'a.db'));
    new Store(db, CATALOG, new TimeKeeper(() => true), { maxPendingSec: 60 });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores each completed cycle once, across repeated runs', () => {
    fill(T0, 180, (m) => (m >= 10 && m < 70) || (m >= 100 && m < 160));
    const now = T0 + 180 * 60;
    assert.equal(runAnalysis(db, now, 16).newCycles, 2);
    assert.equal(runAnalysis(db, now, 16).newCycles, 0);
    const cycles = listEvents(db, T0, now, ['cycle']);
    // Regime after the 10-minute ramp, and the pause since the previous cycle (unknown for the first one); newest first.
    const regime = { durationSec: 3600, steadyKw: 0.35, peakModulation: 2, lowRegime: true, lowRegimeSec: 3000 };
    assert.deepEqual(cycles.map((c) => c.data), [
      { ...regime, offBeforeSec: 1800 },
      { ...regime, offBeforeSec: null },
    ]);
  });

  it('stores the low-regime stretches of each new cycle once, with the defrost before them', () => {
    // A cycle at 0.6 kW, a defrost at minutes 100–102 (flow 5 °C below the return), then 0.3 kW until minute 160.
    for (let m = 0; m < 180; m++) {
      const on = m >= 10 && m < 160;
      const kw = !on ? 0 : m < 100 ? 0.6 : m < 103 ? 0.9 : 0.3;
      db.prepare('INSERT INTO process (ts, compressorModulation, electricPower, flowTemp, returnTemp, heaterOn) VALUES (?, ?, ?, ?, ?, ?)')
        .run(T0 + m * 60, on ? 1 : 0, kw, m >= 100 && m < 103 ? 18 : 25, 23, 0);
    }
    const now = T0 + 180 * 60;
    const first = runAnalysis(db, now, 16);
    assert.deepEqual(first.newLowRegimes, [{ start: T0 + 103 * 60, end: T0 + 160 * 60, steadyKw: 0.3, outdoorTemp: null, afterDefrost: true }]);
    assert.deepEqual(runAnalysis(db, now, 16).newLowRegimes, []);
    const events = listEvents(db, T0, now, ['low_regime']);
    assert.deepEqual(events.map((e) => [e.ts, e.tsEnd, e.data]), [[T0 + 103 * 60, T0 + 160 * 60, { steadyKw: 0.3, outdoorTemp: null, afterDefrost: true }]]);
    // The cycle's median power stays normal, the stretch is in its data.
    const cycle = listEvents(db, T0, now, ['cycle'])[0]!.data as Record<string, unknown>;
    assert.equal(cycle['lowRegime'], false);
    assert.equal(cycle['lowRegimeSec'], 57 * 60);
  });

  it('picks up a cycle that ends after the previous run', () => {
    fill(T0, 60, (m) => m >= 30);
    assert.equal(runAnalysis(db, T0 + 3600, 16).newCycles, 0); // still running
    fill(T0 + 3600, 60, (m) => m < 20);
    assert.equal(runAnalysis(db, T0 + 7200, 16).newCycles, 1);
    assert.equal(listEvents(db, T0, T0 + 7200, ['cycle'])[0]?.tsEnd, T0 + 80 * 60);
  });

  it('reports a new anomaly once and extends it while it lasts', () => {
    fill(T0, 30, () => true, (m) => (m >= 5 ? { returnTemp: 15 } : {})); // ΔT 10 °C from minute 5
    const first = runAnalysis(db, T0 + 30 * 60, 16);
    assert.deepEqual(first.newAnomalies.map((a) => a.kind), ['high_delta_t']);
    fill(T0 + 30 * 60, 30, () => true, () => ({ returnTemp: 15 }));
    const second = runAnalysis(db, T0 + 60 * 60, 16);
    assert.deepEqual(second.newAnomalies, []);
    const stored = listEvents(db, T0, T0 + 3600, ['anomaly']);
    assert.equal(stored.length, 1);
    assert.equal(stored[0]?.tsEnd, T0 + 59 * 60);
  });

  it('judges a cycle longer than the anomaly window when it ends', () => {
    const ins = db.prepare('INSERT INTO process (ts, compressorModulation, electricPower, flowTemp, flowSetpoint) VALUES (?, ?, ?, ?, ?)');
    for (let m = 0; m < 30; m++) ins.run(T0 + m * 60, m >= 5 && m < 25 ? 2 : 0, 0, 25, 22);
    runAnalysis(db, T0 + 30 * 60, 16); // stores the first cycle, ended at minute 25
    // Then 7 hours running, 6 °C above the request: longer than the 6-hour anomaly window.
    const start = T0 + 30 * 60;
    for (let m = 0; m <= 420; m++) ins.run(start + m * 60, m < 420 ? 2 : 0, 0.3, 28, 22);
    const result = runAnalysis(db, start + 421 * 60, 16);
    assert.equal(result.newCycles, 1);
    assert.deepEqual(result.newAnomalies.map((a) => [a.kind, a.start, a.end]), [['flow_above_request', start, start + 420 * 60]]);
  });

  it('flags the electric heater immediately', () => {
    fill(T0, 3, () => true, (m) => (m === 2 ? { heaterOn: 1 } : {}));
    assert.deepEqual(runAnalysis(db, T0 + 180, 16).newAnomalies.map((a) => a.kind), ['heater_on']);
  });
});

describe('runRetention', () => {
  it('deletes minute readings older than the retention and nothing else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pdc-retention-'));
    const db = openDb(join(dir, 'r.db'));
    try {
      new Store(db, CATALOG, new TimeKeeper(() => true), { maxPendingSec: 60 });
      const now = T0;
      for (const age of [400, 396, 394, 1]) db.prepare('INSERT INTO process (ts, flowTemp) VALUES (?, 25)').run(now - age * 86_400);
      db.prepare(`INSERT INTO events (kind, ts) VALUES ('note', ?)`).run(now - 500 * 86_400);
      assert.equal(runRetention(db, now, 395), 2);
      assert.equal((db.prepare('SELECT count(*) AS n FROM process').get() as { n: number }).n, 2);
      assert.equal((db.prepare('SELECT count(*) AS n FROM events').get() as { n: number }).n, 1);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('buildDailyReport', () => {
  it('computes and stores the report from the database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pdc-report-'));
    const db = openDb(join(dir, 'd.db'));
    try {
      new Store(db, CATALOG, new TimeKeeper(() => true), { maxPendingSec: 60 });
      const start = Date.parse('2026-11-12T07:00:00Z') / 1000;
      const ins = db.prepare('INSERT INTO process (ts, compressorModulation, electricPower, flowTemp) VALUES (?, ?, ?, ?)');
      for (let t = start; t < start + 86_400; t += 60) ins.run(t, 2, 0.2, 24);
      db.prepare('INSERT INTO counters (ts, electricEnergyMonth) VALUES (?, ?), (?, ?)').run(start, 46, start + 86_400, 50);
      // Weather from 12 Nov 00:00 (start of the counter day) to the end of the window.
      for (let h = -8; h < 24; h++) db.prepare('INSERT INTO weather (ts, temp) VALUES (?, ?)').run(start + h * 3600, 10);
      db.prepare(`INSERT INTO events (kind, ts, data) VALUES ('anomaly', ?, '{"kind":"short_cycle"}')`).run(start + 3600);

      const report = buildDailyReport(db, '2026-11-13');
      assert.ok(Math.abs((report.electricKwh ?? 0) - 4.8) < 0.01);
      assert.equal(report.electricKwhCounter, 4);
      assert.equal(report.degreeDays, 10);
      // The counter step after midnight is 12 Nov's consumption, normalised on 12 Nov's degree-days.
      assert.equal(report.counterDay?.date, '2026-11-12');
      assert.equal(report.counterDay?.kwh, 4);
      assert.equal(report.counterDay?.kwhPerDegreeDay, 0.4);
      assert.deepEqual(report.counterRecent, { kwh: 4, degreeDays: 10, kwhPerDegreeDay: 0.4, days: 1 });
      assert.deepEqual(report.anomalies, { short_cycle: 1 });
      const stored = db.prepare('SELECT data FROM daily_reports WHERE date = ?').get('2026-11-13') as { data: string };
      assert.equal(JSON.parse(stored.data).date, '2026-11-13');
      // One day of history is not enough for a forecast.
      assert.equal(report.forecast, null);

      // Two earlier days at 0.5 kWh/GG on the counter, then the forecast for 13 Nov, 00–24, at 8 °C.
      for (const date of ['2026-11-10', '2026-11-11']) {
        const counterDay = { ...report.counterDay!, kwh: 5, degreeDays: 10, kwhPerDegreeDay: 0.5 };
        db.prepare('INSERT INTO daily_reports (date, data) VALUES (?, ?)').run(date, JSON.stringify({ ...report, date, counterDay }));
      }
      const next = Date.parse('2026-11-12T23:00:00Z') / 1000;
      const hourly = Array.from({ length: 24 }, (_, h) => ({ ts: next + h * 3600, temp: 8 }));
      const withForecast = buildDailyReport(db, '2026-11-13', undefined, hourly);
      // (4 + 5 + 5) kWh over 30 degree-days, times 12 degree-days.
      assert.ok(withForecast.forecast !== null);
      assert.equal(withForecast.forecast.days, 3);
      assert.ok(Math.abs(withForecast.forecast.kwh - (14 / 30) * 12) < 1e-9);
      assert.equal(withForecast.forecast.window.start, next);
      const reread = JSON.parse((db.prepare('SELECT data FROM daily_reports WHERE date = ?').get('2026-11-13') as { data: string }).data);
      assert.equal(reread.forecast.degreeDays, 12);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
