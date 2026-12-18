import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger, type Logger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import type { PlugConfig, PlugReading } from '../../src/tuya/plug.ts';
import { DHW_DEVICE, PlugReader, plugRows, RECIRC_DEVICE, runPlugRetention, storePlugReading } from '../../src/tuya/reader.ts';
import { dhwDays, quarterAverages, runsAbove, summarizeDhw, type PlugRow } from '../../src/tuya/summary.ts';

const T0 = 1_796_987_700; // a quarter start (1 996 653 × 900)
const close = (actual: number | null | undefined, expected: number, eps = 1e-9) =>
  assert.ok(actual !== null && actual !== undefined && Math.abs(actual - expected) < eps, `${actual} ≠ ${expected}`);

/** One reading a minute from `start`, with the given powers. */
const minutes = (start: number, powers: number[]): PlugRow[] => powers.map((powerW, i) => ({ ts: start + i * 60, powerW }));

describe('water heater figures', () => {
  it('integrates the energy: an hour at 500 W is 0.5 kWh', () => {
    const rows = minutes(T0, Array(60).fill(500));
    const s = summarizeDhw(rows, T0, T0 + 3600);
    close(s.kwh, 0.5);
    close(s.coverage, 1);
  });

  it('does not count gaps longer than 3 minutes, and says how much is covered', () => {
    const rows = [...minutes(T0, Array(30).fill(600)), ...minutes(T0 + 2400, Array(20).fill(600))];
    const s = summarizeDhw(rows, T0, T0 + 3600);
    close(s.kwh, 0.5); // 50 readings × 1 min × 600 W
    close(s.coverage, 50 / 60);
  });

  it('counts compressor cycles and their length; a short gap does not split a cycle', () => {
    const powers = [2, 2, 480, 490, 500, 2, 2, 2, 510, 520, 2];
    const rows = minutes(T0, powers).filter((r) => r.ts !== T0 + 3 * 60); // a missing minute inside the first cycle
    const s = summarizeDhw(rows, T0, T0 + powers.length * 60);
    assert.equal(s.cycles.count, 2);
    assert.equal(s.cycles.avgSec, 150); // 180 s and 120 s
    assert.equal(s.cycles.maxSec, 180);
    assert.equal(s.standbyW, 2);
  });

  it('counts the immersion heater starts and its own energy', () => {
    const powers = [500, 500, 2000, 2000, 2000, 500, 1500, 1500, 2];
    const s = summarizeDhw(minutes(T0, powers), T0, T0 + powers.length * 60);
    assert.equal(s.heater.starts, 2);
    assert.equal(s.heater.sec, 5 * 60);
    // 3 min at 2000 W with the compressor at 500 W → heater 1500 W; 2 min at 1500 W after it, compressor 500 W → 1000 W.
    close(s.heater.kwh, (3 * 1500 + 2 * 1000) / 60 / 1000);
    assert.equal(s.cycles.count, 1, 'compressor and heater are one running stretch');
    // Each run with its own energy.
    assert.deepEqual(s.heater.runs.map((h) => [h.start - T0, h.end - T0]), [[120, 300], [360, 480]]);
    close(s.heater.runs[0]!.kwh, (3 * 1500) / 60 / 1000);
    close(s.heater.runs[1]!.kwh, (2 * 1000) / 60 / 1000);
  });

  it('keeps the compressor share for the whole of a long heater run', () => {
    const powers = [500, ...Array(40).fill(2000), 2];
    const s = summarizeDhw(minutes(T0, powers), T0, T0 + powers.length * 60);
    close(s.heater.kwh, (40 * 1500) / 60 / 1000);
  });

  it('counts the whole power as heater when it starts without the compressor', () => {
    const powers = [2, 1500, 1500, 2];
    close(summarizeDhw(minutes(T0, powers), T0, T0 + 240).heater.kwh, (2 * 1500) / 60 / 1000);
  });

  it('ends a stretch at a long gap', () => {
    const rows = [...minutes(T0, [500, 500]), ...minutes(T0 + 600, [500, 500])];
    assert.equal(runsAbove(rows, 150, T0 + 720).length, 2);
  });

  it('gives empty figures without readings', () => {
    const s = summarizeDhw([], T0, T0 + 3600);
    assert.equal(s.kwh, 0);
    assert.equal(s.coverage, 0);
    assert.deepEqual(s.cycles, { count: 0, avgSec: null, maxSec: null });
    assert.equal(s.standbyW, null);
  });

  it('averages per quarter for long spans', () => {
    const q = quarterAverages(minutes(T0, [...Array(15).fill(100), ...Array(15).fill(300)]));
    assert.deepEqual(q, { ts: [T0, T0 + 900], avgW: [100, 300], maxW: [100, 300] });
  });
});

describe('PlugReader', () => {
  let db: Db;
  let lines: string[];
  const log: Logger = (level, message) => void lines.push(`${level} ${message}`);
  const config: PlugConfig = { host: 'h', port: 6668, deviceId: 'd', localKey: '0123456789abcdef', timeoutMs: 100 };
  const reading: PlugReading = { powerW: 485.8, voltageV: 233.9, currentA: 2.281 };

  /** A clock moved only by the fake sleeps and by each failed attempt (its timeout). */
  const fakeTime = () => {
    let t = 0;
    return { clock: () => t, sleep: async (ms: number) => void (t += ms), spend: (ms: number) => void (t += ms) };
  };

  beforeEach(() => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-plug-')), 'p.db'));
    lines = [];
  });

  it('stores one row per reading', async () => {
    const reader = new PlugReader(db, DHW_DEVICE, config, log, async () => reading);
    await reader.tick(T0);
    await reader.tick(T0 + 60);
    assert.deepEqual(plugRows(db, DHW_DEVICE, T0, T0 + 120), [
      { ts: T0, powerW: 485.8 },
      { ts: T0 + 60, powerW: 485.8 },
    ]);
    assert.deepEqual(reader.status(), { lastReadingTs: T0 + 60, lastReading: reading, failuresInARow: 0, lastError: null });
  });

  it('leaves a gap on failure, logs the first failure and the recovery only', async () => {
    let fail = true;
    const time = fakeTime();
    const reader = new PlugReader(
      db,
      DHW_DEVICE,
      config,
      log,
      async () => {
        time.spend(100);
        if (fail) throw new Error('no answer');
        return reading;
      },
      time.sleep,
      time.clock,
    );
    for (let i = 0; i < 5; i++) await reader.tick(T0 + i * 60);
    assert.equal(reader.status().failuresInARow, 5);
    assert.equal(reader.status().lastError, 'no answer');
    fail = false;
    await reader.tick(T0 + 300);
    assert.deepEqual(lines, ['warn plug reading failed', 'info plug answering again']);
    assert.equal(plugRows(db, DHW_DEVICE, 0, T0 + 600).length, 1);
  });

  it('tries again every 2 s within the minute and stores the reading at the time it came', async () => {
    const time = fakeTime();
    let calls = 0;
    const reader = new PlugReader(
      db,
      DHW_DEVICE,
      { ...config, timeoutMs: 3000 },
      log,
      async () => {
        if (++calls < 4) {
          time.spend(3000); // a failed attempt waits for its timeout
          throw new Error('timeout');
        }
        return reading;
      },
      time.sleep,
      time.clock,
    );
    await reader.tick(T0);
    assert.equal(calls, 4);
    // Three failures of 3 s + 2 s each: the reading comes 15 s into the minute.
    assert.deepEqual(plugRows(db, DHW_DEVICE, T0, T0 + 60), [{ ts: T0 + 15, powerW: 485.8 }]);
    assert.equal(reader.status().failuresInARow, 0);
    assert.deepEqual(lines, []);
  });

  it('gives up before the next minute: one failure for the minute', async () => {
    const time = fakeTime();
    let calls = 0;
    const reader = new PlugReader(
      db,
      DHW_DEVICE,
      { ...config, timeoutMs: 3000 },
      log,
      async () => {
        calls++;
        time.spend(3000);
        throw new Error('timeout');
      },
      time.sleep,
      time.clock,
    );
    await reader.tick(T0);
    assert.equal(calls, 10); // 10 × (3 s + 2 s) = 50 s
    assert.ok(time.clock() <= 50_000);
    assert.equal(reader.status().failuresInARow, 1);
    assert.equal(plugRows(db, DHW_DEVICE, 0, T0 + 60).length, 0);
  });

  it('looks between the minutes and stores only the moments the load switches', async () => {
    let powerW = 0;
    const reader = new PlugReader(db, RECIRC_DEVICE, config, log, async () => ({ ...reading, powerW }));
    await reader.glance(T0 - 5, 1);
    assert.equal(plugRows(db, RECIRC_DEVICE, 0, T0).length, 0, 'nothing to compare with before the first reading');
    await reader.tick(T0);
    for (let t = 5; t < 60; t += 5) {
      if (t === 25) powerW = 7.5;
      await reader.glance(T0 + t, 1);
    }
    await reader.tick(T0 + 60);
    powerW = 7.9; // another power, still on: no row
    await reader.glance(T0 + 65, 1);
    powerW = 0;
    await reader.glance(T0 + 70, 1);
    assert.deepEqual(plugRows(db, RECIRC_DEVICE, T0, T0 + 120), [
      { ts: T0, powerW: 0 },
      { ts: T0 + 25, powerW: 7.5 },
      { ts: T0 + 60, powerW: 7.5 },
      { ts: T0 + 70, powerW: 0 },
    ]);
    assert.deepEqual(runsAbove(plugRows(db, RECIRC_DEVICE, T0, T0 + 120), 1, T0 + 120), [{ start: T0 + 25, end: T0 + 70 }]);
    assert.equal(reader.status().lastReadingTs, T0 + 70);
  });

  it('leaves a failed look to the next one, without counting it as a failure', async () => {
    let fail = false;
    const reader = new PlugReader(db, RECIRC_DEVICE, config, log, async () => {
      if (fail) throw new Error('no answer');
      return reading;
    });
    await reader.tick(T0);
    fail = true;
    await reader.glance(T0 + 5, 1);
    assert.deepEqual(reader.status(), { lastReadingTs: T0, lastReading: reading, failuresInARow: 0, lastError: null });
    assert.deepEqual(lines, []);
  });

  it('never holds two connections: the minute reading waits for a look under way', async () => {
    const time = fakeTime();
    let open = 0;
    let release = () => {};
    const reader = new PlugReader(
      db,
      RECIRC_DEVICE,
      config,
      log,
      async () => {
        assert.equal(++open, 1, 'one connection at a time');
        if (time.clock() > 0) await new Promise<void>((resolve) => (release = resolve));
        open--;
        return reading;
      },
      time.sleep,
      time.clock,
    );
    await reader.tick(T0);
    time.spend(58_000);
    const look = reader.glance(T0 + 58, 1);
    const again = reader.glance(T0 + 59, 1); // still under way: skipped
    const minute = reader.tick(T0 + 60);
    time.spend(2_000);
    release();
    await look;
    await again;
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await minute;
    assert.deepEqual(plugRows(db, RECIRC_DEVICE, T0 + 1, T0 + 120), [{ ts: T0 + 62, powerW: 485.8 }]);
  });

  it('runs a command alone: after the reading under way, before the next, and skips looks meanwhile', async () => {
    const order: string[] = [];
    let open = 0;
    let releaseRead = () => {};
    const reader = new PlugReader(db, RECIRC_DEVICE, config, log, async () => {
      assert.equal(++open, 1, 'one connection at a time');
      order.push('read');
      await new Promise<void>((resolve) => (releaseRead = resolve));
      open--;
      return reading;
    });
    const minute = reader.tick(T0);
    let releaseCommand = () => {};
    const command = reader.exclusive(async () => {
      assert.equal(++open, 1, 'one connection at a time');
      order.push('command');
      await new Promise<void>((resolve) => (releaseCommand = resolve));
      open--;
      return 'done';
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(order, ['read'], 'the command waits for the reading');
    releaseRead();
    await minute;
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(order, ['read', 'command']);
    await reader.glance(T0 + 5, 1); // skipped: a command is under way
    const next = reader.tick(T0 + 60);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(order, ['read', 'command'], 'the next reading waits for the command');
    releaseCommand();
    assert.equal(await command, 'done');
    await new Promise((resolve) => setImmediate(resolve));
    releaseRead();
    await next;
    assert.deepEqual(order, ['read', 'command', 'read']);
  });

  it('a failed command does not block the plug', async () => {
    const reader = new PlugReader(db, RECIRC_DEVICE, config, log, async () => reading);
    await assert.rejects(reader.exclusive(async () => Promise.reject(new Error('refused'))), /refused/);
    assert.equal(await reader.exclusive(async () => 7), 7);
    await reader.tick(T0);
    assert.equal(reader.status().lastReadingTs, T0);
  });

  it('deletes readings older than the retention', () => {
    storePlugReading(db, DHW_DEVICE, T0 - 400 * 86_400, reading);
    storePlugReading(db, DHW_DEVICE, T0, reading);
    assert.equal(runPlugRetention(db, T0, 395), 1);
    assert.equal(plugRows(db, DHW_DEVICE, 0, T0 + 1).length, 1);
    void silentLogger;
  });
});

describe('water heater day by day', () => {
  it('sums each day inside the span, the first and last only in part', () => {
    // 500 W from T0 for 3 hours; days start at T0 - 3600, T0 + 3600 and T0 + 7200 (made-up midnights).
    const rows = minutes(T0, Array(180).fill(500));
    const days = dhwDays(rows, [T0 - 3600, T0 + 3600, T0 + 7200], T0 + 1800, T0 + 3 * 3600);
    assert.deepEqual(days.map((d) => d.ts), [T0 - 3600, T0 + 3600, T0 + 7200]);
    close(days[0]!.kwh, 0.25, 1e-6); // T0 + 30 min to T0 + 1 h
    close(days[1]!.kwh, 0.5, 1e-6);
    close(days[2]!.kwh, 0.5, 1e-6);
    assert.equal(days[0]!.heaterKwh, 0);
    assert.deepEqual(dhwDays(rows, [T0 - 3600, T0 + 3600], T0 + 7200, T0 + 9000).map((d) => d.ts), [T0 + 3600]);
  });
});
