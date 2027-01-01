import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RadiatorController } from '../../src/control/radiator.ts';
import type { BathTempStatus } from '../../src/hue/temperature.ts';
import { silentLogger } from '../../src/log.ts';
import { DEFAULT_SETTINGS, saveSettings } from '../../src/radiator/settings.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';
import type { PlugStatus } from '../../src/tuya/reader.ts';

const at = (local: string) => Date.parse(`${local}:00+01:00`) / 1000;
// Wednesday, in the window 07:00–08:00 that heats ahead (target 21 °C, start below 20.5).
const T0 = at('2026-12-16T07:00');
const ON = { ...DEFAULT_SETTINGS, enabled: true };

/** The Shelly with its own timer, the radiator behind it, the room and the clock. */
class House {
  now = T0;
  relay = false;
  /** When the Shelly's timer runs out. */
  timerEnd = Infinity;
  failing = false;
  /** False: the radiator's own thermostat keeps it from heating. */
  heats = true;
  room: BathTempStatus = { lastTs: T0, lastTemp: 19, changedTs: T0, battery: 80, failuresInARow: 0, lastError: null };
  reading: PlugStatus = { lastReadingTs: null, lastReading: null, failuresInARow: 0, lastError: null };
  motion: number | null = T0 - 3600;
  outSince: number | null = null;
  backTs: number | null = null;
  /** The room's temperature moves by itself; false: the value never changes. */
  alive = true;
  readonly commands: string[] = [];

  readonly on = async (): Promise<number> => {
    this.commands.push('on');
    if (this.failing) throw new Error('shelly: no answer');
    this.relay = true;
    this.timerEnd = this.now + 900;
    return 900;
  };
  readonly off = async (): Promise<void> => {
    this.commands.push('off');
    if (this.failing) throw new Error('shelly: no answer');
    this.relay = false;
    this.timerEnd = Infinity;
  };

  /** The minute readings and the Shelly's timer at `now`. */
  advance(now: number): void {
    this.now = now;
    if (now >= this.timerEnd) {
      this.relay = false;
      this.timerEnd = Infinity;
    }
    if (now % 60 === 0) {
      this.reading = { ...this.reading, lastReadingTs: now, lastReading: { powerW: this.relay && this.heats ? 500 : this.relay ? 1.8 : 0, voltageV: null, currentA: null, on: this.relay } };
      if (this.room.failuresInARow === 0) this.room = { ...this.room, lastTs: now, changedTs: this.alive ? now : this.room.changedTs };
    }
  }
}

describe('RadiatorController', () => {
  let db: Db;
  let house: House;
  let mails: string[];
  let c: RadiatorController;

  const build = () =>
    new RadiatorController({
      db,
      on: house.on,
      off: house.off,
      isOn: async () => {
        if (house.failing) throw new Error('shelly: no answer');
        return house.relay;
      },
      reader: { status: () => house.reading, exclusive: (fn) => fn() },
      room: () => house.room,
      lastMotion: () => house.motion,
      away: { outSince: () => house.outSince, backTs: () => house.backTs },
      notifier: { send: async (subject) => void mails.push(subject) },
      log: silentLogger,
      clock: () => house.now,
    });
  /** The app's clock, every 10 seconds, up to `to`. */
  const runTo = async (to: number) => {
    for (let t = house.now + 10; t <= to; t += 10) {
      house.advance(t);
      await c.tick(t);
    }
  };
  const runs = () => listEvents(db, 0, T0 + 7 * 86_400, ['radiator_auto']).reverse().map((e) => ({ from: e.ts - T0, to: e.tsEnd! - T0, ...(e.data as object) }));

  beforeEach(() => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-radiator-')), 'r.db'));
    saveSettings(db, ON, T0 - 86_400);
    house = new House();
    mails = [];
    house.advance(T0);
    c = build();
  });

  it('does nothing while the routine is off, its default', async () => {
    saveSettings(db, DEFAULT_SETTINGS, T0 - 3600);
    c = build();
    house.relay = true;
    await runTo(T0 + 2 * 3600);
    await c.shutdown(house.now);
    assert.deepEqual(house.commands, []);
    assert.deepEqual([c.status(house.now).enabled, c.status(house.now).running, c.status(house.now).idle], [false, null, null]);
  });

  it('heats up to the target, renewing the timer, and records the run', async () => {
    await runTo(T0 + 1500);
    assert.deepEqual(house.commands, ['on', 'on', 'on', 'on', 'on'], 'at 10 s, then every 5 minutes');
    assert.deepEqual(c.status(T0 + 1500).running, { start: T0 + 10, reason: 'window', tempStart: 19, sec: 1490 });
    house.room.lastTemp = 21.1;
    await runTo(T0 + 1510);
    assert.equal(house.commands.at(-1), 'off');
    assert.equal(house.relay, false);
    assert.equal(c.status(T0 + 1510).idle, 'warm');
    assert.deepEqual(runs(), [{ from: 10, to: 1510, start: 'window', stop: 'warm', tempStart: 19, tempStop: 21.1 }]);
    const sent = house.commands.length;
    house.room.lastTemp = 20.7;
    await runTo(T0 + 3000);
    assert.equal(house.commands.length, sent, 'nothing in between the thresholds');
    assert.deepEqual(mails, []);
  });

  it('switches off at the end of the hours', async () => {
    await runTo(at('2026-12-16T08:01'));
    assert.equal(house.relay, false);
    assert.equal(runs()[0]!.to, 3600);
    assert.equal(house.commands.filter((x) => x === 'off').length, 1);
  });

  it('left alone, the radiator goes off by the Shelly\'s timer', async () => {
    await runTo(T0 + 600);
    await c.shutdown(house.now);
    assert.equal(house.relay, true, 'a restart of the app does not switch it off');
    house.advance(T0 + 600 + 960);
    assert.equal(house.relay, false);
    assert.equal((runs()[0] as { stop?: string }).stop, 'app');
  });

  it('a new start of the app takes the radiator over again', async () => {
    await runTo(T0 + 600);
    await c.shutdown(house.now);
    c = build();
    await runTo(T0 + 1800);
    assert.equal(house.relay, true);
    assert.equal(c.status(house.now).running!.start, T0 + 610);
  });

  it('stops when the temperature is lost, and says so after half an hour', async () => {
    await runTo(T0 + 600);
    house.room = { ...house.room, failuresInARow: 1 };
    await runTo(T0 + 600 + 290);
    assert.equal(house.relay, true, 'a few minutes without an answer are forgiven');
    await runTo(T0 + 600 + 320);
    assert.equal(house.relay, false);
    assert.equal(c.status(house.now).idle, 'no_temp');
    await runTo(T0 + 600 + 320 + 1810);
    await runTo(T0 + 600 + 320 + 2100);
    assert.deepEqual(mails, ['termosifone: manca la temperatura del bagno']);
  });

  it('does not trust a temperature that never moves while it heats', async () => {
    house.alive = false;
    await runTo(T0 + 2600);
    assert.equal(house.relay, true);
    await runTo(T0 + 2800);
    assert.equal(house.relay, false);
    await runTo(T0 + 3500);
    assert.equal(house.relay, false, 'nor starts again on the same value');
    house.alive = true;
    house.advance(T0 + 3540);
    await c.tick(T0 + 3540);
    assert.equal(house.relay, true, 'a new value is good');
  });

  it('never heats for more than 90 minutes in a row, whatever the temperature says, and tells it', async () => {
    saveSettings(db, { ...ON, workdays: [{ fromMin: 7 * 60, toMin: 11 * 60, ahead: true }, { fromMin: 12 * 60, toMin: 13 * 60, ahead: true }] }, T0 - 60);
    c = build();
    await runTo(T0 + 89 * 60);
    assert.equal(house.relay, true);
    await runTo(T0 + 91 * 60);
    assert.equal(house.relay, false);
    assert.deepEqual([c.status(house.now).idle, mails], ['long', ['termosifone: spento dopo 90 minuti']]);
    assert.equal(runs()[0]!.to, 90 * 60 + 10);
    // Off for the rest of the window; the next one heats again.
    await runTo(T0 + 299 * 60);
    assert.equal(house.relay, false);
    await runTo(T0 + 301 * 60);
    assert.equal(house.relay, true);
    assert.equal(mails.length, 1);
  });

  it('leaves it off when somebody switches it off by hand', async () => {
    await runTo(T0 + 600);
    house.relay = false;
    const sent = house.commands.length;
    await runTo(T0 + 3000);
    assert.equal(house.commands.length, sent);
    assert.equal(c.status(house.now).idle, 'by_hand');
    assert.equal((runs()[0] as { stop?: string }).stop, 'altrove');
  });

  it('takes over a radiator left on by hand when it is turned on, and at the end of the hours', async () => {
    saveSettings(db, DEFAULT_SETTINGS, T0 - 3600);
    c = build();
    house.room.lastTemp = 22;
    house.relay = true;
    await runTo(T0 + 120);
    await c.update(ON, house.now);
    await runTo(T0 + 240);
    assert.deepEqual(house.commands, ['off']);
    house.relay = true; // by hand, in the hours: it is left on…
    await runTo(T0 + 3590);
    assert.deepEqual(house.commands, ['off']);
    await runTo(T0 + 3700); // …until they end
    assert.deepEqual(house.commands, ['off', 'off']);
    house.relay = true; // and by hand outside the hours it is left alone
    await runTo(T0 + 3 * 3600);
    assert.deepEqual(house.commands, ['off', 'off']);
  });

  it('turned off in the dashboard, switches off what it had switched on', async () => {
    await runTo(T0 + 300);
    await c.update(DEFAULT_SETTINGS, house.now);
    assert.equal(house.relay, false);
    assert.equal((runs()[0] as { stop?: string }).stop, 'disattivata');
    await runTo(T0 + 1800);
    assert.equal(house.relay, false);
  });

  it('"heat now" works outside the hours and ends by itself, or when asked', async () => {
    house.advance(at('2026-12-16T12:00'));
    house.motion = null;
    await c.boost(30, house.now);
    assert.equal(house.relay, true);
    assert.equal(c.status(house.now).running!.reason, 'boost');
    await runTo(at('2026-12-16T12:29'));
    assert.equal(house.relay, true);
    await runTo(at('2026-12-16T12:31'));
    assert.equal(house.relay, false);
    await c.boost(30, house.now);
    assert.equal(house.relay, true);
    await c.boost(0, house.now);
    assert.equal(house.relay, false);
  });

  it('heats when asked from the watch, at any hour and with nobody at home, and says why when it does not', async () => {
    house.advance(at('2026-12-16T12:00'));
    house.outSince = house.now - 3600;
    await runTo(house.now + 10);
    assert.deepEqual(c.requestState(house.now).block, null);
    assert.equal(await c.request(30, house.now), 'started');
    assert.deepEqual([house.relay, c.status(house.now).running!.reason, c.status(house.now).boostUntil], [true, 'boost', house.now + 1800]);
    assert.equal(await c.request(30, house.now), 'running');
    const end = house.now + 1800;
    await runTo(end - 10);
    assert.equal(house.relay, true);
    await runTo(end);
    assert.equal(house.relay, false);

    house.room.lastTemp = ON.target;
    assert.equal(await c.request(30, house.now), 'warm');
    house.room = { ...house.room, lastTemp: 19, lastTs: house.now - 3600 };
    assert.equal(await c.request(30, house.now), 'no_temp');
    await c.update({ ...ON, enabled: false }, house.now);
    assert.equal(await c.request(30, house.now), 'off');
    assert.equal(c.status(house.now).boostUntil, null);
  });

  it('asked from the watch, leaves nothing to start later when the Shelly does not answer', async () => {
    house.advance(at('2026-12-16T12:00'));
    house.failing = true;
    assert.equal(await c.request(30, house.now), 'failed');
    assert.equal(c.status(house.now).boostUntil, null);
    house.failing = false;
    await runTo(house.now + 900);
    assert.ok(!house.commands.slice(1).includes('on'), 'only the "off" of a start in doubt');
    assert.equal(house.relay, false);
  });

  it('does not take the watch for an answer after 90 minutes without reaching the target', async () => {
    saveSettings(db, { ...ON, workdays: [{ fromMin: 420, toMin: 660, ahead: true }] }, T0 - 3600);
    c = build();
    await runTo(T0 + 91 * 60);
    assert.equal(c.status(house.now).idle, 'long');
    assert.equal(await c.request(30, house.now), 'long');
    assert.equal(house.relay, false);
  });

  it('stopped from the watch, stays off for the rest of the window', async () => {
    house.advance(at('2026-12-16T07:10'));
    house.outSince = T0;
    await runTo(house.now + 10);
    await c.request(30, house.now);
    house.outSince = null;
    await runTo(house.now + 60);
    assert.equal(house.relay, true);
    assert.equal(await c.halt(house.now), 'stopped');
    assert.deepEqual([house.relay, c.status(house.now).boostUntil, c.status(house.now).idle], [false, null, 'by_hand']);
    assert.ok(c.requestState(house.now).offTs! >= house.now);
    assert.equal((runs()[0] as { stop?: string }).stop, 'watch');
    await runTo(at('2026-12-16T07:59'));
    assert.equal(house.relay, false, 'the routine does not start it again');
    house.motion = at('2026-12-17T06:50');
    await runTo(at('2026-12-17T07:10'));
    assert.equal(house.relay, true, 'the next window does');
  });

  it('from the watch, stops only what was asked for', async () => {
    await runTo(T0 + 600);
    assert.equal(house.relay, true);
    assert.equal(await c.halt(house.now), 'not_running');
    assert.equal(house.relay, true, 'the routine goes on');
  });

  it('keeps trying to stop from the watch when the Shelly does not answer', async () => {
    house.advance(at('2026-12-16T12:00'));
    await c.request(30, house.now);
    house.failing = true;
    assert.equal(await c.halt(house.now), 'failed');
    house.failing = false;
    await runTo(house.now + 10);
    assert.equal(house.relay, false);
  });

  it('stops when the household goes out, and starts again when it is back', async () => {
    await runTo(T0 + 600);
    house.outSince = house.now;
    await runTo(T0 + 610);
    assert.equal(house.relay, false);
    assert.equal((runs()[0] as { stop?: string }).stop, 'out');
    assert.deepEqual([c.status(house.now).idle, c.status(house.now).outSince], ['out', T0 + 600]);
    await runTo(T0 + 1800);
    assert.equal(house.relay, false);
    house.outSince = null;
    await runTo(T0 + 1810);
    assert.equal(house.relay, true);
  });

  it('switches off a radiator left on by hand when the household goes out', async () => {
    house.advance(at('2026-12-16T12:00'));
    house.relay = true;
    await runTo(house.now + 300);
    assert.equal(house.relay, true);
    house.outSince = house.now;
    await runTo(house.now + 60);
    assert.equal(house.relay, false);
  });

  it('going out ends "heat now"; asked while out, it heats', async () => {
    house.advance(at('2026-12-16T12:00'));
    await c.boost(30, house.now);
    house.outSince = house.now;
    await runTo(house.now + 10);
    assert.deepEqual([house.relay, c.status(house.now).boostUntil], [false, null]);
    await c.boost(30, house.now);
    await runTo(house.now + 600);
    assert.equal(house.relay, true);
  });

  it('said to be back, the evening window heats before anybody is seen in the bathroom', async () => {
    house.advance(at('2026-12-16T19:30'));
    house.motion = at('2026-12-16T14:00');
    await runTo(house.now + 60);
    assert.equal(c.status(house.now).idle, 'nobody');
    house.backTs = house.now;
    await runTo(house.now + 10);
    assert.equal(house.relay, true);
  });

  it('keeps trying an "off" that does not go through, and tells it', async () => {
    await runTo(T0 + 600);
    house.failing = true;
    house.room.lastTemp = 22;
    await runTo(T0 + 1300);
    assert.deepEqual(mails, ['termosifone: lo Shelly non esegue i comandi']);
    assert.equal(c.status(house.now).failing, true);
    await runTo(T0 + 1700);
    assert.equal(house.relay, false, 'by its own timer');
    house.failing = false;
    await runTo(T0 + 1720);
    assert.equal(c.status(house.now).failing, false);
    const sent = house.commands.length;
    await runTo(T0 + 1900);
    assert.equal(house.commands.length, sent, 'once is enough');
  });

  it('after a start that fails, makes sure it is off and tries again', async () => {
    house.failing = true;
    await runTo(T0 + 20);
    assert.deepEqual(house.commands, ['on', 'off']);
    house.failing = false;
    await runTo(T0 + 320);
    assert.equal(house.relay, true);
    await runTo(T0 + 500);
    assert.equal(house.relay, true, 'the pending "off" is forgotten');
  });

  it('starts again after the timer ran out because no renewal went through', async () => {
    await runTo(T0 + 600);
    house.failing = true;
    await runTo(T0 + 1600);
    assert.equal(house.relay, false);
    assert.equal((runs()[0] as { stop?: string }).stop, 'timer');
    house.failing = false;
    await runTo(T0 + 2300);
    assert.equal(house.relay, true);
  });

  it('tells when the radiator is on but does not heat, once a day', async () => {
    house.heats = false;
    await runTo(T0 + 3000);
    assert.deepEqual(mails, ['termosifone: acceso ma non scalda']);
  });
});
