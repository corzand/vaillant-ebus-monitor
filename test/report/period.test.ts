import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localToUtc, reportWindow } from '../../src/analytics/time.ts';
import type { CounterDay, DailyReport } from '../../src/report/daily.ts';
import {
  buildPeriodSummary,
  displayYield,
  HOUR_TOTALS_VERSION,
  type HourChunk,
  hourTotals,
  PERIOD_COLUMNS,
  runHourTotals,
  summarize,
  TOTALS_KEYS,
  wholeDaysIn,
  type PeriodParts,
  type Totals,
} from '../../src/report/period.ts';
import { openDb, syncColumns, type Db } from '../../src/store/db.ts';
import type { Series } from '../../src/store/queries.ts';

const near = (actual: number | null | undefined, expected: number, tol = 1e-9) =>
  assert.ok(actual !== null && actual !== undefined && Math.abs(actual - expected) <= tol, `expected ${expected}, got ${actual}`);

const H = 1_800_000_000 - (1_800_000_000 % 3600); // a UTC hour
const MIN = 60;

/** Minute rows from `from` to `to` (excluded); `f` gives the values of each minute, `undefined` = no row. */
function rows(from: number, to: number, f: (ts: number) => Partial<Record<(typeof PERIOD_COLUMNS)[number], number | null>> | undefined): Series {
  const s: Series = { ts: [], values: Object.fromEntries(PERIOD_COLUMNS.map((c) => [c, []])) };
  for (let ts = from; ts < to; ts += MIN) {
    const v = f(ts);
    if (v === undefined) continue;
    s.ts.push(ts);
    for (const c of PERIOD_COLUMNS) s.values[c]!.push(v[c] ?? null);
  }
  return s;
}

const running = (on: boolean) => ({ compressorModulation: on ? 20 : 0, electricPower: on ? 0.6 : 0, thermalPower: on ? 2.4 : 0, flowTemp: on ? 28 : 23 });

describe('hourTotals', () => {
  it('integrates each reading up to the next one, in the hour of its own timestamp', () => {
    // On for the first 30 minutes of each hour, two hours, plus the reading that closes the last interval.
    const r = rows(H, H + 2 * 3600 + MIN, (ts) => running((ts - H) % 3600 < 1800));
    const t = hourTotals(r, H, H + 2 * 3600);
    assert.deepEqual([...t.keys()], [H, H + 3600]);
    for (const hour of t.values()) {
      assert.equal(hour.sec, 3600);
      assert.equal(hour.powerSec, 3600);
      near(hour.compressorKwh, 0.3);
      near(hour.thermalKwh, 1.2);
      assert.equal(hour.observedSec, 3600);
      assert.equal(hour.runningSec, 1800);
      assert.equal(hour.cycleStarts, 1);
      assert.equal(hour.flowRunningN, 30);
      near(hour.flowRunningSum / hour.flowRunningN, 28);
    }
  });

  it('does not count a cycle that started before the stretch, and skips the gaps longer than 3 minutes', () => {
    // Running from H − 20 min to H + 10 min, again from H + 40 min; no readings from H + 15 to H + 25 min.
    const r = rows(H - 3600, H + 3600 + MIN, (ts) => {
      if (ts > H + 15 * MIN && ts < H + 25 * MIN) return undefined;
      return running((ts >= H - 20 * MIN && ts < H + 10 * MIN) || ts >= H + 40 * MIN);
    });
    const t = hourTotals(r, H, H + 3600).get(H)!;
    assert.equal(t.cycleStarts, 1);
    assert.equal(t.powerSec, 3600 - 10 * MIN);
    assert.equal(t.runningSec, 10 * MIN + 20 * MIN);
  });

  it("follows the display's daily yield through its increases, whatever the gap between readings", () => {
    const display = [5.0, 5.2, 5.4, 6.1].map((kwh, k) => ({ ts: H + [0, 2, 3, 50][k]! * MIN, kwh }));
    const t = hourTotals(rows(H, H, () => undefined), H, H + 3600, undefined, display).get(H)!;
    near(t.yieldKwh, 1.1);
    assert.equal(t.yieldN, 4);
  });

  it('puts the value after a reset in the hour of the reading after it: energy of the new day', () => {
    // 14.4 at 23:50, reset by the heat pump a few minutes after midnight: 0.1 at 00:10, 0.6 at 00:40.
    const display = [
      { ts: H - 10 * MIN, kwh: 14.4 },
      { ts: H + 10 * MIN, kwh: 0.1 },
      { ts: H + 40 * MIN, kwh: 0.6 },
    ];
    const t = hourTotals(rows(H, H, () => undefined), H - 3600, H + 3600, undefined, display);
    near(t.get(H - 3600)!.yieldKwh, 0);
    near(t.get(H)!.yieldKwh, 0.6);
  });

  it('lets the last reading hold until the end of a span still going on', () => {
    const r = rows(H, H + 10 * MIN, () => running(true));
    const t = hourTotals(r, H, H + 11 * MIN, H + 11 * MIN).get(H)!;
    assert.equal(t.sec, 11 * MIN);
    assert.equal(t.powerSec, 11 * MIN);
    near(t.compressorKwh, (0.6 * 11) / 60);
  });
});

describe('displayYield', () => {
  it('uses the 15-minute reading only before the first minute reading of the same day', () => {
    const midnight = H;
    const minute = [{ ts: H + 10 * 3600, kwh: 8.5 }, { ts: H + 10 * 3600 + MIN, kwh: 8.6 }, { ts: H + 17 * 3600, kwh: 11.1 }];
    // The 15-minute reading lags: 9.8 at 16:45 while the minute one was above 10.9.
    const quarter = [
      { ts: H - 3600, kwh: 14.4 },
      { ts: H + 3600, kwh: 1.6 },
      { ts: H + 10 * 3600 - 15 * MIN, kwh: 8.4 },
      { ts: H + 16 * 3600 + 45 * MIN, kwh: 9.8 },
    ];
    assert.deepEqual(
      displayYield(minute, quarter, [midnight]).map((r) => r.kwh),
      [14.4, 1.6, 8.4, 8.5, 8.6, 11.1],
    );
  });
});

function totals(over: Partial<HourChunk>): HourChunk {
  return { ...(Object.fromEntries(TOTALS_KEYS.map((k) => [k, 0])) as Totals), hour: H, sec: 3600, ...over };
}

/** `n` hours from H, each with the given totals. */
const hoursOf = (n: number, over: Partial<HourChunk>) => Array.from({ length: n }, (_, h) => totals({ ...over, hour: H + h * 3600 }));

function counterDay(date: string, kwh: number | null, powerCut = false): CounterDay {
  return { date, window: reportWindow(date, undefined, 0), kwh, powerCut, meanOutdoor: 8, degreeDays: 12, kwhPerDegreeDay: null, compressorKwh: 2.6, thermalKwh: null };
}

function parts(over: Partial<PeriodParts>): PeriodParts {
  return {
    from: H,
    to: H + 24 * 3600,
    now: H + 30 * 24 * 3600,
    chunks: [],
    midnights: [],
    durations: { complete: 0, totalSec: 0, minSec: null, short: 0 },
    weather: [],
    wholeDays: [],
    reports: [],
    ...over,
  };
}

describe('summarize', () => {
  it('adds the counter of the whole days, telling the days without one and the power cuts', () => {
    const s = summarize(parts({ wholeDays: [{ date: '2026-11-14', counter: counterDay('2026-11-14', 7, true) }, { date: '2026-11-15', counter: null }, { date: '2026-11-16', counter: counterDay('2026-11-16', 5) }] }));
    assert.deepEqual(s.counter, { kwh: 12, days: 3, withValue: 2, powerCuts: 1, first: '2026-11-14', last: '2026-11-16' });
    assert.deepEqual(summarize(parts({})).counter, { kwh: null, days: 0, withValue: 0, powerCuts: 0, first: null, last: null });
  });

  it('takes the yield of each day from the display when it was read that day, from the thermal power otherwise', () => {
    // Day 1 (before the midnight at H + 2 h): thermal power only. Day 2: the display read in one hour out of
    // two; its increase covers both, so the thermal power of the other hour must not be added.
    const s = summarize(
      parts({
        midnights: [H + 2 * 3600],
        chunks: [
          totals({ hour: H, thermalSec: 3600, thermalKwh: 1.5 }),
          totals({ hour: H + 3600, thermalSec: 3600, thermalKwh: 1.4 }),
          totals({ hour: H + 2 * 3600, yieldN: 4, yieldKwh: 3.2, thermalSec: 3600, thermalKwh: 1.5 }),
          totals({ hour: H + 3 * 3600, thermalSec: 3600, thermalKwh: 1.5 }),
        ],
      }),
    );
    near(s.yieldKwh, 1.5 + 1.4 + 3.2);
    assert.equal(s.yieldSource, 'mixed');
    assert.equal(summarize(parts({ chunks: [totals({ yieldN: 1, yieldKwh: 2, thermalSec: 3600 })] })).yieldSource, 'display');
    assert.equal(summarize(parts({})).yieldKwh, null);
  });

  it('gives the COP on the estimated electric energy: compressor plus what the integral misses', () => {
    // One counter day: 5 kWh against 2.6 of compressor, so 2.4 kWh / 24 h = 0.1 kW fixed.
    const reports = [{ date: '2026-11-17', counterDay: counterDay('2026-11-16', 5) } as unknown as DailyReport];
    const day = hoursOf(24, { powerSec: 3600, compressorKwh: 0.125, yieldN: 60, yieldKwh: 0.75, thermalSec: 3600 });
    const s = summarize(parts({ chunks: day, reports }));
    near(s.compressorKwh, 3);
    near(s.electricKwh, 3 + 0.1 * 24);
    near(s.cop, 18 / 5.4);
    // Readings for less than 90 % of the span: no estimate, no COP.
    const holes = summarize(parts({ chunks: day.slice(0, 20), reports }));
    assert.equal(holes.electricKwh, null);
    assert.equal(holes.cop, null);
  });

  it('counts cycles, running time, flow while running and the cycle durations', () => {
    const s = summarize(
      parts({
        chunks: [totals({ observedSec: 3600, runningSec: 1800, cycleStarts: 2, flowRunningSum: 56, flowRunningN: 2 }), totals({ observedSec: 1800, runningSec: 0 })],
        durations: { complete: 2, totalSec: 2400, minSec: 600, short: 1 },
      }),
    );
    assert.equal(s.runningSec, 1800);
    near(s.runningShare, 1800 / 5400);
    assert.deepEqual(s.cycles, { count: 2, completeCount: 2, avgSec: 1200, minSec: 600, short: 1 });
    near(s.meanFlowRunning, 28);
  });

  it('takes the outdoor mean from Open-Meteo, from the sensor without enough hours, and the degree-days over the span', () => {
    const weather = Array.from({ length: 24 }, (_, h) => ({ ts: H + h * 3600, temp: h < 12 ? 6 : 10 }));
    const s = summarize(parts({ weather, chunks: [totals({ outdoorSum: 90, outdoorN: 10 })] }));
    near(s.meanOutdoor, 8);
    assert.equal(s.meanOutdoorSource, 'weather');
    near(s.degreeDays, 12);
    const sensor = summarize(parts({ weather: weather.slice(0, 6), chunks: [totals({ outdoorSum: 90, outdoorN: 10 })] }));
    near(sensor.meanOutdoor, 9);
    assert.equal(sensor.meanOutdoorSource, 'sensor');
    // Half a day: half the degree-days.
    near(summarize(parts({ to: H + 12 * 3600, weather })).degreeDays, 14 / 2);
  });

  it('stops at now when the span reaches into the future', () => {
    const s = summarize(parts({ to: H + 10 * 3600, now: H + 6 * 3600 }));
    assert.equal(s.end, H + 6 * 3600);
    assert.equal(s.hours, 6);
  });
});

describe('wholeDaysIn', () => {
  const at = (y: number, m: number, d: number, h: number) => localToUtc(y, m, d, h, 'Europe/Rome');

  it('lists the local days lying entirely in the span', () => {
    assert.deepEqual(wholeDaysIn(at(2026, 11, 14, 10), at(2026, 11, 17, 0)), ['2026-11-15', '2026-11-16']);
    assert.deepEqual(wholeDaysIn(at(2026, 11, 14, 0), at(2026, 11, 14, 23)), []);
    assert.deepEqual(wholeDaysIn(at(2026, 11, 14, 10), at(2026, 11, 14, 9)), []);
  });

  it('includes the 25-hour day of the clock change', () => {
    assert.deepEqual(wholeDaysIn(at(2026, 10, 25, 0), at(2026, 10, 26, 0)), ['2026-10-25']);
  });
});

describe('period totals from the database', () => {
  let dir: string;
  let db: Db;
  // Four days of minute readings: on 40 minutes every 90, a missing minute every 7 hours, a 20-minute hole.
  const start = H - 4 * 86_400;
  const last = H - 10 * MIN;
  const now = H + 20 * MIN;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-period-'));
    db = openDb(join(dir, 'period.db'));
    syncColumns(db, 'process', [...PERIOD_COLUMNS]);
    const insert = db.prepare(`INSERT INTO process (ts, ${PERIOD_COLUMNS.join(', ')}) VALUES (?${', ?'.repeat(PERIOD_COLUMNS.length)})`);
    let day = 0;
    for (let ts = start; ts <= last; ts += MIN) {
      if (ts % (7 * 3600) === 0 || (ts > start + 86_400 && ts < start + 86_400 + 20 * MIN)) continue;
      const on = (ts - start) % (90 * MIN) < 40 * MIN;
      if (ts % 86_400 === 0) day = 0;
      day += on ? 0.04 : 0;
      const v = running(on);
      insert.run(ts, v.electricPower, v.thermalPower, v.compressorModulation, v.flowTemp, 7 + ((ts / 3600) % 5), Math.round(day * 10) / 10);
    }
  });

  after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores the totals of every complete hour, and recomputes only the last one afterwards', () => {
    const hours = (H - start) / 3600;
    assert.equal(runHourTotals(db, now), hours);
    assert.equal(runHourTotals(db, now), 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM hour_totals').get() as { n: number }).n, hours);
  });

  it('gives the same figures from the stored hours as from the minute readings', () => {
    runHourTotals(db, now);
    const from = start + 5 * 3600 + 17 * MIN;
    const stored = buildPeriodSummary(db, [], from, now + 60, now);
    const raw = buildPeriodSummary(db, [], from, now + 60, now, undefined, Infinity);
    assert.ok(now - from > 2 * 86_400, 'long enough for the stored hours');
    for (const k of ['compressorKwh', 'yieldKwh', 'runningSec', 'runningShare', 'meanFlowRunning', 'coverage', 'meanOutdoor'] as const) near(stored[k] as number, raw[k] as number, 1e-6);
    assert.equal(stored.cycles.count, raw.cycles.count);
    assert.equal(stored.yieldSource, 'display');
    assert.ok(stored.cycles.count >= 50 && stored.coverage > 0.98 && stored.coverage < 1);
  });

  it('takes the cycle durations of long spans from the cycles stored by the analysis job', () => {
    const insert = db.prepare(`INSERT INTO events (kind, ts, ts_end, data) VALUES ('cycle', ?, ?, '{}')`);
    insert.run(start + 3 * 86_400, start + 3 * 86_400 + 600);
    insert.run(start + 3 * 86_400 + 3600, start + 3 * 86_400 + 3600 + 3000);
    insert.run(start - 3600, start); // before the span
    const s = buildPeriodSummary(db, [], start + 3600, now, now);
    assert.deepEqual({ ...s.cycles, count: 0 }, { count: 0, completeCount: 2, avgSec: 1800, minSec: 600, short: 1 });
    db.prepare(`DELETE FROM events WHERE kind = 'cycle'`).run();
  });

  it('includes the readings still in memory', () => {
    // Three minutes at 6 kW just before now: the last one holds until now.
    const pending = [3, 2, 1].map((k) => ({ ts: now - k * MIN, values: { electricPower: 6, compressorModulation: 50 } }));
    const without = buildPeriodSummary(db, [], H - 3600, now, now);
    const withPending = buildPeriodSummary(db, pending, H - 3600, now, now);
    near((withPending.compressorKwh ?? 0) - (without.compressorKwh ?? 0), (6 * 3 * MIN) / 3600);
  });

  it(`recomputes everything when the computation changes (version ${HOUR_TOTALS_VERSION})`, () => {
    db.prepare(`UPDATE meta SET value = '0' WHERE key = 'hour_totals_version'`).run();
    db.prepare('UPDATE hour_totals SET compressorKwh = 99').run();
    assert.equal(runHourTotals(db, now), (H - start) / 3600);
    assert.ok((db.prepare('SELECT max(compressorKwh) AS m FROM hour_totals').get() as { m: number }).m < 1);
  });

  it('keeps the table columns in step with the totals', () => {
    const cols = (db.prepare('PRAGMA table_info(hour_totals)').all() as { name: string }[]).map((c) => c.name);
    assert.deepEqual(cols, ['hour', ...TOTALS_KEYS]);
  });
});

describe('yield from midnight, as the "Oggi" tile', () => {
  // 16 Nov 2026 on the Pi: the minute reading of the display yield starts at 10:30; before it, only the
  // 15-minute one, which still read yesterday's 14.4 at midnight and lagged in the afternoon.
  const midnight = localToUtc(2026, 11, 16, 0, 'Europe/Rome');
  const at = (h: number, m = 0) => midnight + h * 3600 + m * MIN;
  let dir: string;
  let db: Db;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-yield-'));
    db = openDb(join(dir, 'yield.db'));
    syncColumns(db, 'process', [...PERIOD_COLUMNS]);
    syncColumns(db, 'counters', ['thermalYieldToday']);
    const quarter = db.prepare('INSERT INTO counters (ts, thermalYieldToday) VALUES (?, ?)');
    quarter.run(at(0) - 15 * MIN, 14.4);
    quarter.run(at(0), 14.4);
    // Reset after midnight: from 00:15, +0.2 every quarter of an hour, up to 8.2 at 10:15.
    for (let k = 1; k <= 41; k++) quarter.run(at(0, 15 * k), Math.round(k * 0.2 * 10) / 10);
    quarter.run(at(16, 45), 9.8); // lagging
    // Minute readings from 10:30: 8.5, growing to 11.1 at 17:00; the thermal power all day, ~4 % lower.
    const minute = db.prepare('INSERT INTO process (ts, yieldToday, thermalPower) VALUES (?, ?, ?)');
    for (let ts = at(0); ts <= at(17); ts += MIN) {
      const kwh = ts >= at(10, 30) ? Math.round((8.5 + ((ts - at(10, 30)) / (at(17) - at(10, 30))) * 2.6) * 10) / 10 : null;
      minute.run(ts, kwh, 0.62);
    }
  });

  after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('equals the display value: the 15-minute readings before 10:30, the minute ones after, no fake reset', () => {
    const s = buildPeriodSummary(db, [], midnight, at(17, 1), at(17, 1));
    assert.equal(s.yieldSource, 'display');
    near(s.yieldKwh, 11.1, 1e-6);
  });

  it('gives the same over a long span, from the stored hours', () => {
    runHourTotals(db, at(18));
    const long = buildPeriodSummary(db, [], midnight - 3 * 86_400, at(17, 1), at(17, 1));
    near(long.yieldKwh, 11.1, 1e-6);
  });
});
