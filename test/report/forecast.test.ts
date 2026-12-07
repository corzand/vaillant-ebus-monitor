import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { reportWindow } from '../../src/analytics/time.ts';
import type { DailyReport } from '../../src/report/daily.ts';
import { previousDate } from '../../src/report/build.ts';
import { checkForecast, coefficient, counterRatio, forecastWindow } from '../../src/report/forecast.ts';
import { formatDailyReport } from '../../src/report/format.ts';

const near = (actual: number | undefined, expected: number) => assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);

/** A report with only what the forecast reads: the controller counter on the day before `date`. */
function report(date: string, kwhPerDegreeDay: number | null, degreeDays: number | null): DailyReport {
  const kwh = kwhPerDegreeDay === null || degreeDays === null ? null : kwhPerDegreeDay * degreeDays;
  return {
    date,
    window: reportWindow(date),
    coverage: 1,
    meanOutdoor: degreeDays === null ? null : 20 - degreeDays,
    meanOutdoorSource: 'weather',
    meanOutdoorSensor: null,
    meanOutdoorWeather: null,
    degreeDays,
    electricKwh: null,
    electricKwhCounter: null,
    thermalKwh: null,
    cop: null,
    kwhPerDegreeDay: null,
    counterDay: {
      date: previousDate(date),
      window: reportWindow(date, undefined, 0),
      kwh,
      powerCut: false,
      meanOutdoor: degreeDays === null ? null : 20 - degreeDays,
      degreeDays,
      kwhPerDegreeDay,
      compressorKwh: null,
      thermalKwh: null,
    },
    compressorHours: null,
    compressorStarts: null,
    cycles: { count: 0, completeCount: 0, avgSec: null, minSec: null },
    meanFlowRunning: null,
    anomalies: {},
    comparison: { previousKwhPerDegreeDay: null, oldSetupKwhPerDegreeDay: 0.43 },
    forecast: null,
    forecastCheck: null,
  } as DailyReport;
}

describe('forecast coefficient', () => {
  it('needs 3 usable days and weighs colder days more (Σ kWh ÷ Σ degree-days)', () => {
    assert.equal(coefficient([report('2026-11-14', 0.4, 10), report('2026-11-13', 0.3, 12)]), null);
    // 4 + 3.6 + 2.5 kWh over 10 + 12 + 5 degree-days.
    const c = coefficient([report('2026-11-14', 0.4, 10), report('2026-11-13', 0.3, 12), report('2026-11-12', 0.5, 5)]);
    near(c?.value, 10.1 / 27);
    assert.equal(c?.days, 3);
  });

  it('leaves out mild days and days without data, and keeps the last 7', () => {
    const reports = [report('2026-11-20', 1, 1), report('2026-11-19', null, 10)];
    for (let d = 18; d >= 9; d--) reports.push(report(`2026-11-${String(d).padStart(2, '0')}`, d <= 11 ? 9 : 0.3, 10));
    const c = coefficient(reports);
    assert.equal(c?.days, 7);
    near(c?.value, 0.3); // days 18 → 12; the old ones at 9 are beyond the last 7
  });
});

describe('counterRatio', () => {
  it('works from one day, skips reports without a counter day or with a power cut', () => {
    const old = { ...report('2026-11-15', 0.4, 10), counterDay: undefined };
    const cut = report('2026-11-14', 0.1, 10);
    cut.counterDay = { ...cut.counterDay!, powerCut: true };
    const r = counterRatio([report('2026-11-17', 0.4, 10), report('2026-11-16', 0.3, 10), old, cut]);
    near(r?.kwhPerDegreeDay, 0.35);
    assert.equal(r?.days, 2);
    near(r?.kwh, 7);
    assert.equal(counterRatio([old, cut]), null);
  });
});

describe('forecastWindow and checkForecast', () => {
  const history = [report('2026-11-14', 0.35, 12), report('2026-11-13', 0.35, 11), report('2026-11-12', 0.35, 13)];
  // The report of 14 Nov forecasts 14 Nov, 00–24; the report of 15 Nov holds its counter step.
  const window = reportWindow('2026-11-15', undefined, 0);
  const hourly = (temp: number, hours = 24) => Array.from({ length: hours }, (_, h) => ({ ts: window.start + h * 3600, temp }));

  it('multiplies the forecast degree-days by the coefficient', () => {
    const f = forecastWindow(history, hourly(7.5), window);
    near(f?.kwh, 0.35 * 12.5);
    near(f?.meanOutdoor, 7.5);
    assert.equal(f?.days, 3);
  });

  it('gives no forecast without enough forecast hours', () => {
    assert.equal(forecastWindow(history, hourly(7.5, 12), window), null);
    assert.equal(forecastWindow(history, [], window), null);
  });

  it('compares yesterday’s forecast with the counter step of the same calendar day', () => {
    const yesterday = { ...report('2026-11-14', 0.35, 12), forecast: forecastWindow(history, hourly(7.5), window) };
    const today = report('2026-11-15', 0.4, 12);
    const check = checkForecast(yesterday, today);
    near(check?.forecastKwh, 4.375);
    near(check?.actualKwh, 4.8);
    assert.equal(checkForecast(yesterday, report('2026-11-16', 0.4, 12)), null); // another window
  });

  it('writes the forecast and yesterday’s check in the email', () => {
    const r = { ...report('2026-11-15', 0.4, 12), forecast: forecastWindow(history, hourly(7.5), window), forecastCheck: { forecastKwh: 4.375, actualKwh: 4.8 } };
    const { text } = formatDailyReport(r);
    assert.match(text, /Previsione per oggi \(00–24, contatore\): circa 4,4 kWh \(media esterna prevista 7,5 °C, 12,5 gradi-giorno × 0,35 kWh\/GG degli ultimi 3 giorni\)/);
    assert.match(text, /Previsione per ieri: 4,4 kWh, contatore 5 kWh \(\+10%\)/);
    assert.match(formatDailyReport(report('2026-11-15', 0.4, 12)).text, /Previsione per oggi: non disponibile/);
  });
});
