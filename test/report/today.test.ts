import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportWindow } from '../../src/analytics/time.ts';
import type { CounterDay, DailyReport } from '../../src/report/daily.ts';
import { buildToday, computeToday, energyModel, MIN_FIT_DAYS } from '../../src/report/today.ts';
import { openDb } from '../../src/store/db.ts';

const near = (actual: number | null | undefined, expected: number, tol = 1e-9) =>
  assert.ok(actual !== null && actual !== undefined && Math.abs(actual - expected) <= tol, `expected ${expected}, got ${actual}`);

/** A stored report with only the counter day the tile reads. */
function report(date: string, counter: Partial<CounterDay> | null, forecast: DailyReport['forecast'] = null): DailyReport {
  const counterDay: CounterDay | null =
    counter === null
      ? null
      : { date, window: reportWindow(date, undefined, 0), kwh: 5, powerCut: false, meanOutdoor: 8, degreeDays: 12, kwhPerDegreeDay: 5 / 12, compressorKwh: 2.5, thermalKwh: null, ...counter };
  return { date, counterDay, forecast } as unknown as DailyReport;
}

// 17 Nov 2026, local midnight (Italy, UTC+1) and 10:00.
const SINCE = Date.parse('2026-11-16T23:00:00Z') / 1000;
const NOW = SINCE + 10 * 3600;

describe('energyModel', () => {
  it('with few days takes the whole difference as a fixed power (15 Nov 2026: 5 kWh against 2.64)', () => {
    const m = energyModel([report('2026-11-16', { kwh: 5, compressorKwh: 2.64 })]);
    near(m?.fixedKw, 2.36 / 24);
    assert.equal(m?.perCompressorKwh, 0);
    assert.equal(m?.kind, 'fixed');
    assert.equal(m?.days, 1);
  });

  it('skips old reports, power cuts and days without the integral', () => {
    const m = energyModel([
      report('2026-11-20', null),
      report('2026-11-19', { powerCut: true }),
      report('2026-11-18', { compressorKwh: null }),
      report('2026-11-17', { kwh: 4, compressorKwh: 2 }),
      report('2026-11-16', { kwh: 5, compressorKwh: 2 }),
    ]);
    near(m?.fixedKw, 2.5 / 24);
    assert.equal(m?.days, 2);
    assert.equal(energyModel([report('2026-11-20', null)]), null);
  });

  it(`from ${MIN_FIT_DAYS} days splits a fixed power from a share of the compressor's energy`, () => {
    // missing = 0.05 kW × 24 h + 0.5 × compressor kWh.
    const reports = [1, 2, 3, 4, 5].map((a, i) => report(`2026-11-${20 - i}`, { compressorKwh: a, kwh: a + 0.05 * 24 + 0.5 * a }));
    const m = energyModel(reports);
    assert.equal(m?.kind, 'fitted');
    near(m?.fixedKw, 0.05, 1e-9);
    near(m?.perCompressorKwh, 0.5, 1e-9);
  });

  it('never gives a negative term', () => {
    // The difference shrinks as the compressor works more: no proportional part, all fixed.
    const shrinking = [1, 2, 3, 4, 5].map((a, i) => report(`2026-11-${20 - i}`, { compressorKwh: a, kwh: a + 3 - 0.4 * a }));
    const m = energyModel(shrinking);
    assert.equal(m?.perCompressorKwh, 0);
    near(m?.fixedKw, (3 - 0.4 * 3) / 24);
    // Purely proportional days: no fixed part.
    const proportional = [1, 2, 3, 4, 5].map((a, i) => report(`2026-11-${20 - i}`, { compressorKwh: a, kwh: a * 1.8 - 0.1 }));
    const p = energyModel(proportional);
    assert.equal(p?.fixedKw, 0);
    assert.ok(p!.perCompressorKwh > 0.7 && p!.perCompressorKwh < 0.8);
    // Same compressor energy every day: the two terms cannot be told apart, all fixed.
    const same = [1, 2, 3, 4, 5].map((_, i) => report(`2026-11-${20 - i}`, { compressorKwh: 2, kwh: 4 }));
    near(energyModel(same)?.fixedKw, 2 / 24);
  });
});

describe('computeToday', () => {
  // Compressor on from 06:00 to 08:00 at 0.5 kW, off otherwise; a reading every minute.
  const minutes = (n: number) => Array.from({ length: n }, (_, m) => ({ ts: SINCE + m * 60, kw: m >= 360 && m < 480 ? 0.5 : 0 }));
  const power = minutes(10 * 60);
  const reports = [report('2026-11-17', { kwh: 5, compressorKwh: 2.5 }, { window: reportWindow('2026-11-18', undefined, 0), kwh: 4.4, meanOutdoor: 8, degreeDays: 12, coefficient: 0.37, days: 3 })];
  const input = { date: '2026-11-17', since: SINCE, now: NOW, power, yieldReadings: [{ ts: SINCE + 900, kwh: 0 }, { ts: NOW - 60, kwh: 5.6 }], reports };

  it('adds to the compressor energy since midnight the fixed consumption learnt from the counter', () => {
    const t = computeToday(input);
    near(t.compressorKwh, 1);
    near(t.coverage, 1);
    near(t.hours, 10);
    near(t.model?.fixedKw, 2.5 / 24);
    near(t.electricKwh, 1 + (2.5 / 24) * 10);
  });

  it('keeps growing while the compressor is off', () => {
    const later = computeToday({ ...input, power: minutes(11 * 60), now: NOW + 3600 });
    near(later.compressorKwh, 1);
    near(later.electricKwh! - computeToday(input).electricKwh!, 2.5 / 24);
  });


  it('shows the heat pump’s daily yield as read, and this morning’s forecast for the day', () => {
    const t = computeToday(input);
    assert.equal(t.yieldKwh, 5.6);
    assert.equal(t.yieldTs, NOW - 60);
    assert.equal(t.forecastKwh, 4.4);
  });

  it('ignores yesterday’s yield before the first reading after midnight', () => {
    const t = computeToday({ ...input, yieldReadings: [{ ts: SINCE - 60, kwh: 14.4 }] });
    assert.equal(t.yieldKwh, null);
  });

  it('gives no estimate with a gap in the readings or without any counter day', () => {
    const gap = computeToday({ ...input, power: power.filter((p) => p.ts >= SINCE + 3 * 3600) });
    near(gap.coverage, 0.7, 0.01);
    near(gap.compressorKwh, 1);
    assert.equal(gap.electricKwh, null);
    const noModel = computeToday({ ...input, reports: [report('2026-11-17', null)] });
    assert.equal(noModel.electricKwh, null);
    assert.equal(noModel.forecastKwh, null);
  });
});

describe('buildToday', () => {
  it('reads the database and the readings still in memory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pdc-today-'));
    const db = openDb(join(dir, 'd.db'));
    try {
      db.exec('ALTER TABLE process ADD COLUMN "electricPower" REAL; ALTER TABLE process ADD COLUMN "yieldToday" REAL; ALTER TABLE counters ADD COLUMN "thermalYieldToday" REAL');
      const insert = db.prepare('INSERT INTO process (ts, electricPower, yieldToday) VALUES (?, ?, ?)');
      // Yesterday evening (left out), then 08:00–09:00 at 0.6 kW.
      insert.run(SINCE - 120, 0.6, 14.4);
      for (let m = 0; m < 60; m++) insert.run(SINCE + 8 * 3600 + m * 60, 0.6, 3 + m / 100);
      db.prepare('INSERT INTO counters (ts, thermalYieldToday) VALUES (?, ?)').run(SINCE + 900, 0);
      db.prepare('INSERT INTO daily_reports (date, data) VALUES (?, ?)').run('2026-11-17', JSON.stringify(report('2026-11-17', { kwh: 5, compressorKwh: 2.5 })));
      const pending = [{ ts: SINCE + 9 * 3600, values: { electricPower: 0, yieldToday: 3.7 } }];

      const t = buildToday(db, pending, SINCE + 9 * 3600 + 30);
      assert.equal(t.date, '2026-11-17');
      assert.equal(t.since, SINCE);
      near(t.compressorKwh, 0.6);
      assert.equal(t.yieldKwh, 3.7);
      // Only one hour of readings since midnight: no estimate.
      assert.equal(t.electricKwh, null);
      near(t.model?.fixedKw, 2.5 / 24);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
