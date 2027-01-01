import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecircController } from '../../src/control/recirc.ts';
import type { Logger } from '../../src/log.ts';
import { DEFAULT_SETTINGS, saveSettings, type RecircSettings } from '../../src/recirc/settings.ts';
import { storePipeTemp } from '../../src/recirc/store.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';
import type { PlugReader, PlugStatus } from '../../src/tuya/reader.ts';

const T0 = 1_797_436_800;
const ON: RecircSettings = { ...DEFAULT_SETTINGS, enabled: true };

/** The recirculation plug as the reader sees it: the switch sets the power, as the pump draws it. */
class FakePlug {
  powerW = 0;
  readTs: number | null = null;
  /** Commands that fail before one goes through (Infinity: all of them). */
  failing = 0;
  /** A failing command goes through all the same: only its answer is lost. */
  deaf = false;
  readonly commands: boolean[] = [];

  status(): PlugStatus {
    return {
      lastReadingTs: this.readTs,
      lastReading: this.readTs === null ? null : { powerW: this.powerW, voltageV: 230, currentA: this.powerW / 230 },
      failuresInARow: 0,
      lastError: null,
    };
  }

  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  readonly switchPump = async (on: boolean): Promise<boolean | null> => {
    this.commands.push(on);
    if (this.failing > 0) {
      this.failing--;
      if (this.deaf) this.powerW = on ? 7.5 : 0;
      throw new Error('plug recirc: no answer in 100 ms');
    }
    this.powerW = on ? 7.5 : 0;
    return on;
  };
}

describe('RecircController', () => {
  let db: Db;
  let plug: FakePlug;
  let mails: string[];
  let streaming: boolean;
  const log: Logger = () => {};

  const controller = (now = T0 - 7200) =>
    new RecircController({
      now: () => now,
      db,
      reader: plug as unknown as PlugReader,
      motionStreaming: () => streaming,
      notifier: { send: async (subject) => void mails.push(subject) },
      log,
      switchPump: plug.switchPump,
      sleep: async () => {},
    });
  const events = (kind: string) =>
    listEvents(db, 0, T0 + 86_400, [kind])
      .reverse()
      .map((e) => ({ ts: e.ts, tsEnd: e.tsEnd, data: e.data as Record<string, unknown> }));

  beforeEach(() => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-recirc-')), 'r.db'));
    plug = new FakePlug();
    mails = [];
    streaming = true;
  });

  it('does nothing while the routine is off, its default', async () => {
    const c = controller();
    plug.powerW = 7.5;
    plug.readTs = T0;
    await c.reading(T0, 25);
    await c.motion(T0 + 10);
    await c.tick(T0 + 15);
    await c.shutdown(T0 + 20);
    assert.deepEqual(plug.commands, []);
    assert.deepEqual(c.status(T0 + 20), { enabled: false, running: null, pipeTemp: 25, stuck: false });
    assert.deepEqual(mails, []);
  });

  it('starts on motion with a cold pipe, stops when the pipe rises and records the run', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    await c.motion(T0);
    assert.deepEqual(plug.commands, [true]);
    assert.deepEqual(c.status(T0 + 30).running, { start: T0, reason: 'cold', tempStart: 25, sec: 30 });
    await c.reading(T0 + 60, 24.8); // the cold water of the loop goes by first
    await c.reading(T0 + 120, 25);
    await c.reading(T0 + 130, 25.2);
    assert.deepEqual(plug.commands, [true, false]);
    assert.equal(c.status(T0 + 131).running, null);
    assert.deepEqual(events('recirc_auto'), [{ ts: T0, tsEnd: T0 + 130, data: { start: 'cold', stop: 'rising', tempStart: 25, tempStop: 25.2 } }]);
    assert.deepEqual(events('recirc_settings'), [{ ts: T0 - 3600, tsEnd: null, data: { from: { enabled: false }, to: { enabled: true } } }]);
  });

  it('does not start with a warm pipe, and records that at most every half hour', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 31);
    for (const s of [0, 60, 600, 1800]) await c.motion(T0 + s);
    assert.deepEqual(plug.commands, []);
    assert.deepEqual(
      events('recirc_skip').map((e) => e.ts),
      [T0, T0 + 1800],
    );
    assert.deepEqual(events('recirc_skip')[0]!.data, { temp: 31, below: 30 });
  });

  it('stops at the longest run', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    await c.motion(T0);
    plug.readTs = T0 + 290;
    await c.tick(T0 + 295);
    assert.deepEqual(plug.commands, [true]);
    await c.tick(T0 + 300);
    assert.deepEqual(plug.commands, [true, false]);
    assert.equal(events('recirc_auto')[0]!.data['stop'], 'max');
  });

  it('runs on time without the probe, and mails about the probe once', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.motion(T0);
    assert.deepEqual(c.status(T0).running?.reason, 'no_probe');
    await c.tick(T0 + 240);
    assert.deepEqual(plug.commands, [true, false]);
    await c.motion(T0 + 1000);
    await c.tick(T0 + 1240);
    assert.deepEqual(plug.commands, [true, false, true, false]);
    assert.deepEqual(mails, ['ricircolo: la sonda del tubo non risponde']);
    assert.deepEqual(events('recirc_auto')[0]!.data, { start: 'no_probe', stop: 'max', tempStart: null, tempStop: null });
  });

  it('notices a pump switched off elsewhere: the run is over, no command', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    await c.motion(T0);
    plug.powerW = 0;
    plug.readTs = T0 + 20; // too early to tell: the plug may not have reported the start yet
    await c.tick(T0 + 20);
    assert.notEqual(c.status(T0 + 20).running, null);
    plug.readTs = T0 + 45;
    await c.tick(T0 + 45);
    assert.equal(c.status(T0 + 45).running, null);
    assert.deepEqual(plug.commands, [true]);
    assert.equal(events('recirc_auto')[0]!.data['stop'], 'altrove');
    await c.motion(T0 + 100); // within the pause
    assert.deepEqual(plug.commands, [true]);
  });

  it('keeps trying to switch off a plug that does not answer, and mails after two minutes', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    await c.motion(T0);
    plug.failing = Infinity;
    await c.reading(T0 + 100, 25.2);
    await c.reading(T0 + 110, 25.4);
    assert.deepEqual(plug.commands, [true, false, false, false], 'three tries');
    assert.equal(c.status(T0 + 110).stuck, true);
    await c.tick(T0 + 115); // the next try is 10 s after the last
    assert.equal(plug.commands.length, 4);
    await c.tick(T0 + 120);
    assert.equal(plug.commands.length, 7);
    assert.deepEqual(mails, []);
    await c.tick(T0 + 230);
    assert.deepEqual(mails, ['ricircolo: la pompa non si spegne']);
    plug.failing = 0;
    await c.tick(T0 + 240);
    assert.equal(c.status(T0 + 240).stuck, false);
    assert.equal(plug.powerW, 0);
    const n = plug.commands.length;
    await c.tick(T0 + 260);
    assert.equal(plug.commands.length, n, 'no more tries once off');
    assert.deepEqual(mails, ['ricircolo: la pompa non si spegne']);
  });

  it('a start the plug refuses leaves no run, and is tried again after the pause', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    plug.failing = 3;
    await c.motion(T0);
    assert.deepEqual(plug.commands, [true, true, true]);
    assert.equal(c.status(T0).running, null);
    assert.deepEqual(events('recirc_auto'), []);
    await c.motion(T0 + 600);
    assert.deepEqual(plug.commands, [true, true, true, true]);
    assert.notEqual(c.status(T0 + 600).running, null);
  });

  it('turning the routine off ends a run under way; new rules apply at once', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 32);
    await c.motion(T0);
    assert.deepEqual(plug.commands, []);
    await c.update({ ...ON, startBelow: 35 }, T0 + 10);
    await c.motion(T0 + 20);
    assert.deepEqual(plug.commands, [true]);
    await c.update({ ...ON, startBelow: 35, enabled: false }, T0 + 60);
    assert.deepEqual(plug.commands, [true, false]);
    assert.equal(events('recirc_auto')[0]!.data['stop'], 'disattivata');
    await c.motion(T0 + 2000);
    assert.deepEqual(plug.commands, [true, false]);
    assert.deepEqual(
      events('recirc_settings').map((e) => e.data),
      [
        { from: { enabled: false }, to: { enabled: true } },
        { from: { startBelow: 30 }, to: { startBelow: 35 } },
        { from: { enabled: true }, to: { enabled: false } },
      ],
    );
  });

  it('at the first reading of the plug, switches off a pump left on, only with the routine on', async () => {
    plug.powerW = 7.5;
    await controller().tick(T0); // no reading yet
    plug.readTs = T0;
    const off = controller();
    await off.tick(T0);
    assert.deepEqual(plug.commands, [], 'routine off: the pump is not touched');

    saveSettings(db, ON, T0);
    const c = controller();
    await c.tick(T0 + 5);
    assert.deepEqual(plug.commands, [false]);
    plug.powerW = 7.5; // on again by hand
    await c.tick(T0 + 10);
    assert.deepEqual(plug.commands, [false], 'only at the first reading');
  });

  it('never takes a run of its own for a pump left on', async () => {
    saveSettings(db, ON, T0 - 60);
    const c = controller();
    await c.reading(T0 - 30, 25);
    await c.motion(T0); // before the plug's first reading
    plug.readTs = T0 + 5;
    await c.tick(T0 + 5);
    assert.deepEqual(plug.commands, [true]);
    assert.notEqual(c.status(T0 + 5).running, null);
  });

  it('after a restart, knows the pipe from its last stored reading', async () => {
    saveSettings(db, ON, T0 - 7200);
    storePipeTemp(db, T0 - 1800, 24.2);
    const c = controller(T0);
    assert.equal(c.status(T0).pipeTemp, 24.2);
    await c.motion(T0 + 10);
    assert.deepEqual(c.status(T0 + 10).running?.reason, 'cold');
    assert.deepEqual(mails, []);
    // Too old to be trusted: no reading.
    storePipeTemp(db, T0 + 86_400 - 2 * 3600, 31);
    assert.equal(controller(T0 + 86_400).status(T0 + 86_400).pipeTemp, null);
  });

  it('outside the hours, motion does not start the pump and is not recorded', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    const night = T0 + 6.5 * 3600; // 23:30 in Italy
    await c.reading(night - 600, 20);
    await c.motion(night);
    assert.deepEqual(plug.commands, []);
    assert.deepEqual(events('recirc_skip'), []);
    await c.update({ ...ON, fromMin: 0, toMin: 0 }, night + 10);
    await c.motion(night + 20);
    assert.deepEqual(plug.commands, [true]);
  });

  it('ends its run when the app stops', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    await c.motion(T0);
    await c.shutdown(T0 + 50);
    assert.deepEqual(plug.commands, [true, false]);
    assert.equal(events('recirc_auto')[0]!.data['stop'], 'app');
  });

  it('mails once when the bridge sends no motion for half an hour, only with the routine on', async () => {
    const c = controller();
    streaming = false;
    await c.tick(T0);
    await c.tick(T0 + 1800);
    assert.deepEqual(mails, []);
    await c.update(ON, T0 + 1800);
    await c.tick(T0 + 1810);
    await c.tick(T0 + 3609);
    assert.deepEqual(mails, []);
    await c.tick(T0 + 3610);
    await c.tick(T0 + 4000);
    assert.deepEqual(mails, ['ricircolo: il sensore di movimento non arriva']);
    streaming = true;
    await c.tick(T0 + 4010);
    streaming = false;
    await c.tick(T0 + 4020);
    await c.tick(T0 + 5820);
    assert.equal(mails.length, 2, 'a new silence is told again');
  });

  it('runs once when asked from the watch, and says why not the other times', async () => {
    const c = controller();
    await c.update({ ...ON, maxSec: 480 }, T0 - 3600);
    await c.reading(T0 - 600, 25);
    assert.deepEqual(c.requestState(T0), { block: null, waitSec: 0 });
    assert.equal(await c.request(T0), 'started');
    assert.deepEqual(c.status(T0 + 30).running, { start: T0, reason: 'watch', tempStart: 25, sec: 30 });
    assert.equal(await c.request(T0 + 30), 'running');
    await c.motion(T0 + 40);
    await c.tick(T0 + 295);
    assert.deepEqual(plug.commands, [true]);
    await c.tick(T0 + 300);
    assert.deepEqual(plug.commands, [true, false], 'five minutes, though the routine may run for eight');
    assert.equal(await c.request(T0 + 400), 'pause');
    assert.deepEqual(c.requestState(T0 + 400), { block: 'pause', waitSec: 500 });
    assert.deepEqual(events('recirc_auto'), [{ ts: T0, tsEnd: T0 + 300, data: { start: 'watch', stop: 'max', tempStart: 25, tempStop: 25 } }]);
    await c.reading(T0 + 890, 31);
    assert.equal(await c.request(T0 + 900), 'warm');
    assert.deepEqual(events('recirc_skip'), [], 'a refusal is told to who asked, not recorded');
    assert.deepEqual(plug.commands, [true, false]);
  });

  it('is stopped from the watch only when it was started from there', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    assert.equal(await c.halt(T0 - 100), 'not_running');
    await c.motion(T0);
    assert.equal(await c.halt(T0 + 10), 'not_running');
    assert.deepEqual(plug.commands, [true]);
    await c.tick(T0 + 300);
    await c.request(T0 + 1000);
    assert.equal(await c.halt(T0 + 1060), 'stopped');
    assert.deepEqual(plug.commands, [true, false, true, false]);
    assert.deepEqual(events('recirc_auto')[1]!.data, { start: 'watch', stop: 'watch', tempStart: 25, tempStop: 25 });
    assert.equal(await c.request(T0 + 1070), 'pause');
  });

  it('tells the watch when the pump does not switch off', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    await c.request(T0);
    plug.failing = 3;
    assert.equal(await c.halt(T0 + 60), 'stuck');
    await c.tick(T0 + 75);
    assert.equal(plug.powerW, 0, 'tried again until it is off');
  });

  it('two requests at once start the pump once', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    assert.deepEqual(await Promise.all([c.request(T0), c.request(T0)]), ['started', 'running']);
    assert.deepEqual(plug.commands, [true]);
  });

  it('refuses the watch with the routine off, and with a pump on by hand', async () => {
    const c = controller();
    await c.reading(T0 - 600, 25);
    assert.equal(await c.request(T0), 'off');
    await c.update(ON, T0);
    plug.powerW = 7.5;
    plug.readTs = T0 + 60;
    assert.equal(await c.request(T0 + 70), 'running');
    assert.equal(c.requestState(T0 + 60 + 151).block, null, 'an old reading says nothing');
    assert.deepEqual(plug.commands, []);
  });

  it('refuses the watch while the pump does not switch off', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    await c.request(T0);
    plug.failing = Infinity;
    await c.tick(T0 + 300);
    assert.equal(await c.request(T0 + 1000), 'stuck');
  });

  it('tells the watch that the plug does not answer, and lets it ask again', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    plug.failing = 3;
    assert.equal(await c.request(T0), 'failed');
    assert.equal(await c.request(T0 + 20), 'started');
    assert.deepEqual(plug.commands, [true, true, true, true]);
  });

  it('switches off a pump that started without answering, at the next reading', async () => {
    const c = controller();
    await c.update(ON, T0 - 3600);
    await c.reading(T0 - 600, 25);
    plug.readTs = T0 - 30;
    await c.tick(T0 - 5);
    plug.failing = 3;
    plug.deaf = true;
    assert.equal(await c.request(T0), 'failed');
    await c.tick(T0 + 20);
    assert.deepEqual(plug.commands, [true, true, true]);
    plug.readTs = T0 + 60;
    await c.tick(T0 + 65);
    assert.deepEqual(plug.commands, [true, true, true, false]);
    assert.equal(plug.powerW, 0);
    assert.equal(await c.request(T0 + 70), 'pause');
    // Once: a pump switched on by hand later is left alone.
    plug.powerW = 7.5;
    plug.readTs = T0 + 120;
    await c.tick(T0 + 125);
    assert.equal(plug.commands.length, 4);
  });

  it('keeps the ten minutes across a restart of the app', async () => {
    const before = controller();
    await before.update(ON, T0 - 3600);
    await before.reading(T0 - 600, 25);
    await before.request(T0);
    await before.shutdown(T0 + 60);
    const c = controller(T0 + 90);
    await c.reading(T0 + 91, 25);
    assert.equal(await c.request(T0 + 100), 'pause');
    assert.equal(await c.request(T0 + 660), 'started');
  });
});
