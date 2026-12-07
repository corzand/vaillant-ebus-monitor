import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { reportWindow } from '../../src/analytics/time.ts';
import { computeDailyReport, OLD_SETUP, type DailyInput } from '../../src/report/daily.ts';
import { counterRatio } from '../../src/report/forecast.ts';
import { formatDailyReport } from '../../src/report/format.ts';

const DATE = '2026-11-13';
const WINDOW = reportWindow(DATE); // 12 Nov 08:00 → 13 Nov 08:00 (Italy)
const COUNTER_DAY = { date: '2026-11-12', window: reportWindow(DATE, undefined, 0) }; // 12 Nov 00:00 → 13 Nov 00:00
const near = (actual: number | null, expected: number, tol = 1e-6) =>
  assert.ok(actual !== null && Math.abs(actual - expected) <= tol, `expected ${expected}, got ${actual}`);

/**
 * One day of minute readings: compressor running 50 minutes every 100, at 0.35 kW electric and
 * 2.1 kW thermal (COP 6), flow 24 °C, outdoor 10 °C. Starts 6 hours before the window.
 */
function day(): DailyInput {
  const ts: number[] = [];
  const v = { compressorModulation: [] as (number | null)[], electricPower: [] as (number | null)[], thermalPower: [] as (number | null)[], flowTemp: [] as (number | null)[], outdoorTemp: [] as (number | null)[] };
  for (let t = WINDOW.start - 6 * 3600; t < WINDOW.end; t += 60) {
    const on = (t - WINDOW.start + 6 * 3600) % 6000 < 3000;
    ts.push(t);
    v.compressorModulation.push(on ? 2 : 0);
    v.electricPower.push(on ? 0.35 : 0);
    v.thermalPower.push(on ? 2.1 : 0);
    v.flowTemp.push(on ? 24 : 22);
    v.outdoorTemp.push(10);
  }
  const counterTs = [WINDOW.start - 300, WINDOW.start + 12 * 3600, WINDOW.end];
  return {
    date: DATE,
    window: WINDOW,
    counterDay: COUNTER_DAY,
    process: { ts, values: v },
    counters: { ts: counterTs, values: { electricEnergyMonth: [46, 47, 48], compressorHours: [13170, 13171, 13173], compressorStarts: [7551, 7553, 7555] } },
    // From the start of the counter day (12 Nov 00:00) to the end of the window.
    weather: Array.from({ length: 32 }, (_, h) => ({ ts: COUNTER_DAY.window.start + h * 3600, temp: 9.5 })),
    anomalies: { short_cycle: 1 },
    previous: null,
  };
}

describe('computeDailyReport', () => {
  const r = computeDailyReport(day());

  // The window starts 360 minutes after the data, i.e. at minute 60 of a 100-minute period:
  // it contains the "on" slots of periods 4 to 17, so 14 × 50 = 700 minutes of compressor.
  const ON_HOURS = 700 / 60;

  it('integrates electric and thermal energy and computes the COP', () => {
    near(r.electricKwh, ON_HOURS * 0.35, 1e-6);
    near(r.thermalKwh, ON_HOURS * 2.1, 1e-6);
    near(r.cop, 6, 0.01);
    near(r.coverage, 1, 0.001);
  });

  it('uses the controller counters for energy, hours and starts (brief values of 11–12 November)', () => {
    assert.equal(r.electricKwhCounter, 2);
    assert.equal(r.compressorHours, 3);
    assert.equal(r.compressorStarts, 4);
  });

  it('prefers the running total over the monthly counter, which restarts when the system is switched off', () => {
    const input = day();
    // Switched off at midday: the monthly counter restarts from 0, the total keeps counting.
    input.counters.values = { ...input.counters.values, electricEnergyMonth: [46, 0, 1], electricEnergyTotal: [8590, 8592, 8593] };
    assert.equal(computeDailyReport(input).electricKwhCounter, 3);
    input.counters.values = { ...input.counters.values, electricEnergyTotal: [null, null, null] };
    assert.equal(computeDailyReport(input).electricKwhCounter, 1);
  });

  it('prefers the Open-Meteo mean for degree-days and keeps the sensor mean for comparison', () => {
    assert.equal(r.meanOutdoorSource, 'weather');
    near(r.meanOutdoor, 9.5);
    near(r.meanOutdoorSensor, 10);
    near(r.degreeDays, 10.5);
    near(r.kwhPerDegreeDay, (ON_HOURS * 0.35) / 10.5);
  });

  it('falls back to the sensor without enough weather data', () => {
    const report = computeDailyReport({ ...day(), weather: [] });
    assert.equal(report.meanOutdoorSource, 'sensor');
    near(report.degreeDays, 10);
  });

  it('marks a day with readings for less than 90% of it as incomplete, without kWh per degree-day', () => {
    const input = day();
    const keep = input.process.ts.map((t) => t < WINDOW.start + 12 * 3600);
    input.process.ts = input.process.ts.filter((_, i) => keep[i]);
    for (const k of Object.keys(input.process.values) as (keyof typeof input.process.values)[]) {
      input.process.values[k] = input.process.values[k]!.filter((_, i) => keep[i]);
    }
    const report = computeDailyReport(input);
    near(report.coverage, 0.5, 0.01);
    assert.equal(report.partial, true);
    // The power integral has a gap; the controller counter does not depend on the Pi and stays valid.
    assert.equal(report.electricKwhCounter, 2);
    assert.equal(report.kwhPerDegreeDay, null);
    near(report.counterDay?.kwhPerDegreeDay ?? null, 2 / 10.5);
    const { subject, text } = formatDailyReport(report);
    assert.match(subject, /^Report del 2026-11-13 \(incompleto, 50% dei dati\): /);
    assert.match(text, /giornata incompleta/);
    assert.equal(r.partial, false);
  });

  it('counts the cycles starting inside the window with their durations', () => {
    assert.equal(r.cycles.count, 14);
    assert.equal(r.cycles.avgSec, 3000);
    assert.equal(r.cycles.minSec, 3000);
    near(r.meanFlowRunning, 24);
  });

  it('carries the anomalies and the comparisons', () => {
    assert.deepEqual(r.anomalies, { short_cycle: 1 });
    assert.equal(r.comparison.oldSetupKwhPerDegreeDay, OLD_SETUP.kwhPerDegreeDay);
    const next = computeDailyReport({ ...day(), previous: r });
    assert.equal(next.comparison.previousKwhPerDegreeDay, r.kwhPerDegreeDay);
  });

  it('reports missing data as null rather than zero', () => {
    const empty = computeDailyReport({ ...day(), process: { ts: [], values: {} }, counters: { ts: [], values: {} }, weather: [] });
    assert.equal(empty.electricKwh, null);
    assert.equal(empty.cop, null);
    assert.equal(empty.meanOutdoor, null);
    assert.equal(empty.kwhPerDegreeDay, null);
    assert.equal(empty.coverage, 0);
  });
});

describe('counter day (controller counter on the calendar day before the report)', () => {
  const r = computeDailyReport(day());

  it('gives the counter step to the previous calendar day, with that day’s degree-days', () => {
    assert.equal(r.counterDay?.date, '2026-11-12');
    assert.deepEqual(r.counterDay?.window, COUNTER_DAY.window);
    assert.equal(r.counterDay?.kwh, 2);
    assert.equal(r.counterDay?.powerCut, false);
    near(r.counterDay?.degreeDays ?? null, 10.5);
    near(r.counterDay?.kwhPerDegreeDay ?? null, 2 / 10.5);
  });

  it('integrates the compressor power over the same calendar day', () => {
    // Data from 02:00 (91.7% of the day): 13 periods of 100 min plus 20 min, i.e. 670 min at 0.35 kW,
    // less the last minute (the integral stops at the last reading of the day, as in the report window).
    near(r.counterDay?.compressorKwh ?? null, (669 / 60) * 0.35);
    near(r.counterDay?.thermalKwh ?? null, (669 / 60) * 2.1);
  });

  it('has no step without a reading after the midnight update', () => {
    const input = day();
    input.counters = { ts: [WINDOW.start - 300, COUNTER_DAY.window.end + 600], values: { electricEnergyTotal: [8596, 8601] } };
    assert.equal(computeDailyReport(input).counterDay?.kwh, null);
    input.counters.ts[1] = COUNTER_DAY.window.end + 3600;
    assert.equal(computeDailyReport(input).counterDay?.kwh, 5);
  });

  it('keeps a day with a power cut out of the ratios (monthly counter 0 → back to the month’s total, 14 Nov 2026)', () => {
    const input = day();
    input.counters = {
      ts: [WINDOW.start - 300, WINDOW.start + 3600, COUNTER_DAY.window.end + 3600],
      values: { electricEnergyMonth: [57, 0, 58], electricEnergyTotal: [8596, 8596, 8597] },
    };
    const cut = computeDailyReport(input);
    assert.equal(cut.counterDay?.powerCut, true);
    assert.equal(cut.counterDay?.kwh, 1);
    assert.equal(cut.counterDay?.kwhPerDegreeDay, null);
    assert.equal(counterRatio([cut]), null);
    assert.match(formatDailyReport(cut).text, /senza corrente, giorno escluso dai confronti/);
  });

  it('does not take a month at 0 that grows only by the day’s step for a power cut (the 1st, summer)', () => {
    const input = day();
    // The 1st: 0 all day, then the 1st's own consumption.
    input.counters = {
      ts: [WINDOW.start - 300, WINDOW.start + 3600, COUNTER_DAY.window.end + 3600],
      values: { electricEnergyMonth: [0, 0, 4], electricEnergyTotal: [8700, 8700, 8704] },
    };
    assert.equal(computeDailyReport(input).counterDay?.powerCut, false);
    // Summer, heating off: the month stays at 0.
    input.counters.values = { electricEnergyMonth: [0, 0, 0], electricEnergyTotal: [8900, 8900, 8900] };
    assert.equal(computeDailyReport(input).counterDay?.powerCut, false);
  });
});

describe('formatDailyReport', () => {
  it('leads with the controller counter and compares the recent days with the old setup, same measure', () => {
    const report = { ...computeDailyReport(day()), counterRecent: { kwh: 8, degreeDays: 20, kwhPerDegreeDay: 0.4, days: 2 } };
    const { subject, text } = formatDailyReport(report);
    assert.match(subject, /^Report del 2026-11-13: gio 12\/11 2 kWh, 0,19 kWh\/GG$/);
    assert.match(text, /Consumo elettrico di gio 12\/11 \(contatore della centralina, come il display, ±1 kWh\): 2 kWh con 10,5 gradi-giorno \(9,5 °C\) → 0,19 kWh\/GG/);
    assert.match(text, /Stesso giorno, solo compressore: 3,9 kWh/);
    // 0.40 against the old setup's 0.426: 6% less.
    assert.match(text, /Ultimi 2 giorni: 8 kWh su 20,0 gradi-giorno → 0,40 kWh\/GG; vecchio assetto 0,43 \(-6%\), stessa misura/);
    assert.match(text, /Energia elettrica del compressore: 4,1 kWh; termica 24,5 kWh; rapporto 6,0/);
    assert.match(text, /cicli corti del compressore \(1\)/);
  });

  it('says when the counter is missing', () => {
    const input = day();
    input.counters = { ts: [], values: {} };
    const { subject, text } = formatDailyReport(computeDailyReport(input));
    assert.match(subject, /contatore n\/d$/);
    assert.match(text, /Consumo elettrico di ieri \(contatore della centralina\): non disponibile/);
    assert.match(text, /Confronto con il vecchio assetto: non disponibile/);
  });
});
