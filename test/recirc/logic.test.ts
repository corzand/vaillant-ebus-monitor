import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RULES, inHours, RecircLogic, REQUEST_MAX_SEC, REQUEST_PAUSE_SEC } from '../../src/recirc/logic.ts';

const T0 = 1_797_436_800;

/** The run of 16 Dec 2026 at 17:26:15 (seconds from the pump's start, °C on the probe). */
const RUN_16_DEC: [number, number][] = [
  [89, 29.9], [109, 29.7], [124, 29.5], [134, 29.3], [144, 29.1], [154, 28.9], [204, 29.1], [209, 29.3], [215, 29.5], [220, 29.7],
];

describe('recirculation hours', () => {
  // 18 Dec 2026 (winter time, UTC+1) and 1 Jul 2026 (summer time, UTC+2), in UTC.
  const winter = (h: number, m: number) => Date.UTC(2026, 11, 18, h - 1, m) / 1000;
  const summer = (h: number, m: number) => Date.UTC(2026, 6, 1, h - 2, m) / 1000;

  it('count in local time, from the first minute to the last one excluded, in winter and summer', () => {
    for (const local of [winter, summer]) {
      assert.equal(inHours(local(5, 59), 360, 1380), false);
      assert.equal(inHours(local(6, 0), 360, 1380), true);
      assert.equal(inHours(local(22, 59), 360, 1380), true);
      assert.equal(inHours(local(23, 0), 360, 1380), false);
    }
  });

  it('may pass midnight, and the same minute twice means all day', () => {
    assert.equal(inHours(winter(23, 30), 22 * 60, 6 * 60), true);
    assert.equal(inHours(winter(3, 0), 22 * 60, 6 * 60), true);
    assert.equal(inHours(winter(12, 0), 22 * 60, 6 * 60), false);
    for (const h of [0, 3, 12, 23]) assert.equal(inHours(winter(h, 0), 0, 0), true);
  });

  it('by default from 06:00 to 23:00: motion outside does not start the pump', () => {
    assert.deepEqual([DEFAULT_RULES.fromMin, DEFAULT_RULES.toMin], [360, 1380]);
    const logic = new RecircLogic();
    logic.reading(winter(23, 20), 20);
    assert.deepEqual(logic.motion(winter(23, 30)), { action: 'skip', reason: 'hours', temp: 20 });
    logic.reading(winter(5, 50), 19);
    assert.deepEqual(logic.motion(winter(5, 59)), { action: 'skip', reason: 'hours', temp: 19 });
    assert.equal(logic.motion(winter(6, 0)).action, 'start');
  });
});

describe('recirculation logic', () => {
  it('starts below the threshold only, and stops on the second rise after the first minute', () => {
    const logic = new RecircLogic();
    logic.reading(T0 - 600, 29.9);
    assert.deepEqual(logic.motion(T0), { action: 'start', reason: 'cold', temp: 29.9 });
    let stop = null;
    for (const [s, v] of RUN_16_DEC) stop ??= logic.reading(T0 + s, v);
    // The dip first (no rise), then 29.1 (one rise), 29.3 (two): stop at 3:29, as simulated on the real run.
    assert.deepEqual(stop, { action: 'stop', reason: 'rising', temp: 29.3, afterSec: 209 });
    assert.equal(logic.running(), false);
  });

  it('does not start with a warm pipe, nor again within the pause', () => {
    const logic = new RecircLogic();
    logic.reading(T0, 30);
    assert.deepEqual(logic.motion(T0 + 10), { action: 'skip', reason: 'warm', temp: 30 });
    logic.reading(T0 + 20, 25);
    assert.equal(logic.motion(T0 + 30).action, 'start');
    assert.deepEqual(logic.motion(T0 + 40), { action: 'skip', reason: 'running', temp: 25 });
    assert.equal(logic.tick(T0 + 30 + DEFAULT_RULES.maxSec)?.action, 'stop');
    assert.deepEqual(logic.motion(T0 + 400), { action: 'skip', reason: 'pause', temp: 25 });
    assert.equal(logic.motion(T0 + 30 + DEFAULT_RULES.maxSec + DEFAULT_RULES.minPauseSec).action, 'start');
  });

  it('never stops on a rise in the first minute, and ignores repeated values', () => {
    const logic = new RecircLogic();
    logic.reading(T0 - 60, 25);
    logic.motion(T0);
    assert.equal(logic.reading(T0 + 20, 25.2), null);
    assert.equal(logic.reading(T0 + 30, 25.4), null, 'two rises, but within the first minute');
    assert.equal(logic.reading(T0 + 40, 25.4), null, 'same value: not a fall');
    assert.equal(logic.reading(T0 + 65, 25.6)?.action, 'stop');
  });

  it('stops at 5 minutes when the pipe never rises', () => {
    const logic = new RecircLogic();
    logic.reading(T0, 20);
    logic.motion(T0);
    assert.equal(logic.tick(T0 + 299), null);
    assert.deepEqual(logic.tick(T0 + 300), { action: 'stop', reason: 'max', temp: 20, afterSec: 300 });
  });

  it('without a recent probe runs 4 minutes, as the old routine; a reading coming back takes over', () => {
    const logic = new RecircLogic();
    logic.reading(T0, 22);
    const later = T0 + DEFAULT_RULES.probeStaleSec + 60;
    assert.deepEqual(logic.motion(later), { action: 'start', reason: 'no_probe', temp: null });
    assert.equal(logic.tick(later + 239), null);
    assert.equal(logic.tick(later + 240)?.action, 'stop');

    const back = new RecircLogic();
    back.motion(T0);
    back.reading(T0 + 30, 21);
    back.reading(T0 + 70, 21.2);
    assert.equal(back.reading(T0 + 80, 21.4)?.action, 'stop');
  });

  it('ends the run when the pump goes off elsewhere, and keeps the pause', () => {
    const logic = new RecircLogic();
    logic.reading(T0, 20);
    logic.motion(T0);
    logic.stoppedElsewhere(T0 + 100);
    assert.equal(logic.running(), false);
    assert.equal(logic.motion(T0 + 200).action, 'skip');
  });
});

describe('recirculation simulation', () => {
  it('replays real runs: starts only with a cold pipe, stops when it rises', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { openDb } = await import('../../src/store/db.ts');
    const { storePlugReading, RECIRC_DEVICE } = await import('../../src/tuya/reader.ts');
    const { storePipeTemp } = await import('../../src/recirc/store.ts');
    const { simulate } = await import('../../src/recirc/simulate.ts');
    const db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-sim-')), 's.db'));
    const on = { powerW: 7.5, voltageV: 230, currentA: 0.05 };
    const off = { powerW: 0, voltageV: 230, currentA: 0 };
    // Two real 5-minute runs: the first with a cold pipe (the run of 16 Dec), the second an hour later with the pipe still warm.
    storePipeTemp(db, T0 - 600, 29.9);
    for (const [s, v] of RUN_16_DEC) storePipeTemp(db, T0 + s, v);
    storePipeTemp(db, T0 + 1800, 33);
    for (const start of [T0, T0 + 3600]) {
      storePlugReading(db, RECIRC_DEVICE, start - 60, off);
      storePlugReading(db, RECIRC_DEVICE, start, on);
      for (let t = 60; t < 300; t += 60) storePlugReading(db, RECIRC_DEVICE, start + t, on);
      storePlugReading(db, RECIRC_DEVICE, start + 310, off);
    }
    const s = simulate(db, T0 - 300, T0 + 7200);
    assert.equal(s.motionsUsed, 'real runs');
    assert.equal(s.real.length, 2);
    assert.deepEqual(s.runs, [{ start: T0, stop: T0 + 209, reason: 'rising', tempStart: 29.9 }]);
    assert.deepEqual(s.skipped, [{ ts: T0 + 3600, reason: 'warm', temp: 33 }]);
  });
});

describe('hot water asked from the watch', () => {
  const cold = (rules = DEFAULT_RULES) => {
    const logic = new RecircLogic(rules);
    logic.reading(T0 - 600, 20);
    return logic;
  };

  it('is a run like the others: it stops when the pipe rises', () => {
    const logic = cold();
    assert.equal(logic.requestSkip(T0), null);
    assert.deepEqual(logic.request(T0), { action: 'start', reason: 'watch', temp: 20 });
    assert.equal(logic.reading(T0 + 100, 20.2), null);
    assert.deepEqual(logic.reading(T0 + 110, 20.4), { action: 'stop', reason: 'rising', temp: 20.4, afterSec: 110 });
  });

  it('starts at any hour, someone is there', () => {
    const night = Date.UTC(2026, 11, 18, 2, 0) / 1000;
    const logic = new RecircLogic();
    logic.reading(night - 60, 18);
    assert.deepEqual(logic.motion(night), { action: 'skip', reason: 'hours', temp: 18 });
    assert.equal(logic.request(night).action, 'start');
  });

  it('one run at a time, and none with the pipe already warm', () => {
    const logic = cold();
    logic.motion(T0);
    assert.deepEqual(logic.request(T0 + 10), { action: 'skip', reason: 'running', temp: 20 });
    const warm = new RecircLogic();
    warm.reading(T0 - 60, DEFAULT_RULES.startBelow);
    assert.deepEqual(warm.request(T0), { action: 'skip', reason: 'warm', temp: DEFAULT_RULES.startBelow });
  });

  it('never runs longer than 5 minutes nor within 10 of the last run, whatever the settings', () => {
    assert.deepEqual([REQUEST_MAX_SEC, REQUEST_PAUSE_SEC], [300, 600]);
    const loose = { ...DEFAULT_RULES, maxSec: 480, fallbackSec: 480, minPauseSec: 0 };
    for (const logic of [cold(loose), new RecircLogic(loose)]) {
      assert.equal(logic.request(T0).action, 'start');
      assert.equal(logic.tick(T0 + 299), null);
      assert.equal(logic.tick(T0 + 300)?.action, 'stop');
      assert.equal(logic.requestWait(T0 + 301), 599);
      assert.equal(logic.requestSkip(T0 + 899), 'pause');
      assert.equal(logic.requestSkip(T0 + 900), null);
    }
    // Motion keeps its own rules.
    const motion = cold(loose);
    motion.motion(T0);
    assert.equal(motion.tick(T0 + 300), null);
    assert.equal(motion.tick(T0 + 480)?.action, 'stop');
    assert.equal(motion.requestSkip(T0 + 500), 'pause', 'the pause counts from any run');
  });

  it('keeps to shorter rules, and to a longer pause', () => {
    const logic = cold({ ...DEFAULT_RULES, maxSec: 200, minPauseSec: 1200 });
    logic.request(T0);
    assert.equal(logic.tick(T0 + 200)?.action, 'stop');
    assert.equal(logic.requestSkip(T0 + 1300), 'pause');
    assert.equal(logic.requestSkip(T0 + 1400), null);
  });

  it('waits after a run from before a restart, not after a start that failed', () => {
    const logic = cold();
    logic.ranUntil(T0 - 100);
    logic.ranUntil(T0 - 5000);
    assert.equal(logic.requestWait(T0), 500);
    assert.equal(logic.motion(T0).action, 'start', 'motion does as before');
    const failed = cold();
    failed.request(T0);
    failed.notStarted(T0);
    assert.equal(failed.requestSkip(T0 + 5), null);
    assert.equal(failed.motion(T0 + 5).action, 'skip');
  });
});
