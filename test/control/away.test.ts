import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AwaySwitch, LEAVING_SEC } from '../../src/control/away.ts';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';
import { PowerStrip } from '../../src/tuya/strip.ts';
import { FakeStrip } from '../support/fake-strip.ts';

const T0 = 1_797_400_000;

describe('AwaySwitch', () => {
  let db: Db;
  let on: boolean | null;
  let motion: number | null;
  let failing: boolean;
  let offs: number[];
  let ons: number[];
  let away: AwaySwitch;

  const build = () =>
    new AwaySwitch({
      db,
      strip: {
        awayOn: () => on,
        turnOffAway: async (now) => {
          offs.push(now!);
          if (failing) throw new Error('power strip: no answer');
          return (on = false);
        },
        turnOnAway: async (now) => {
          ons.push(now!);
          if (failing) throw new Error('power strip: no answer');
          return (on = true);
        },
      },
      lastMotion: () => motion,
      log: silentLogger,
    });
  const events = () => listEvents(db, 0, T0 + 86_400, ['away']).map((e) => [e.ts, e.tsEnd, (e.data as { back: string }).back]);

  beforeEach(() => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-away-')), 'a.db'));
    [on, motion, failing, offs, ons] = [false, T0 - 600, false, [], []];
    away = build();
  });

  it('follows the switch, and never writes for it', async () => {
    on = null;
    await away.check(T0);
    assert.deepEqual([away.outSince(), away.backTs()], [null, null], 'the strip not read yet');
    on = false;
    await away.check(T0);
    assert.equal(away.outSince(), null);
    on = true;
    await away.check(T0 + 60);
    await away.check(T0 + 7200);
    assert.equal(away.outSince(), T0 + 60);
    on = false;
    await away.check(T0 + 7260);
    assert.deepEqual([away.outSince(), away.backTs()], [null, T0 + 7260]);
    assert.deepEqual(events(), [[T0 + 60, T0 + 7260, 'switch']]);
    assert.deepEqual([offs, ons], [[], []]);
  });

  it('takes motion for a return only a while after leaving, and then switches the outlet off', async () => {
    on = true;
    await away.check(T0);
    motion = T0 + LEAVING_SEC - 1;
    await away.check(T0 + LEAVING_SEC);
    assert.equal(away.outSince(), T0, 'still leaving');
    assert.deepEqual(offs, []);
    motion = T0 + 9000;
    assert.equal(away.outSince(), null, 'back at once, before the command');
    await away.check(T0 + 9005);
    assert.deepEqual([offs, on, away.backTs()], [[T0 + 9005], false, T0 + 9000]);
    assert.deepEqual(events(), [[T0, T0 + 9000, 'motion']]);
    on = true;
    await away.check(T0 + 9600);
    assert.equal(away.outSince(), T0 + 9600, 'the next time out is seen');
  });

  it('is back all the same when the outlet cannot be switched off, and tries again every 5 minutes', async () => {
    on = true;
    await away.check(T0);
    motion = T0 + 3600;
    failing = true;
    for (let t = T0 + 3600; t < T0 + 4200; t += 10) await away.check(t);
    assert.deepEqual(offs, [T0 + 3600, T0 + 3900]);
    assert.equal(away.outSince(), null);
    failing = false;
    await away.check(T0 + 4200);
    assert.equal(on, false);
    assert.equal(events().length, 1);
  });

  it('on a strip, names only its own outlet, and leaves the others as they are', async () => {
    const fake = new FakeStrip();
    try {
      const strip = new PowerStrip({ host: '127.0.0.1', port: await fake.start(), localKey: fake.key.toString(), timeoutMs: 1000, dhwOutlet: 1, recircOutlet: 2, awayOutlet: 3, recircW: 7.5 });
      const real = new AwaySwitch({ db, strip, lastMotion: () => motion, log: silentLogger });
      fake.switches['3'] = true;
      await strip.status();
      await real.check(T0);
      assert.equal(real.outSince(), T0);
      motion = T0 + 3600;
      await real.check(T0 + 3600);
      await strip.status();
      await real.check(T0 + 3660);
      assert.equal(real.outSince(), null);
      assert.deepEqual(fake.switches, { '1': true, '2': false, '3': false });
      const commands = fake.requests.filter((r) => r.cmd === 0x0d).map((r) => (r.json as { data: { dps: unknown } }).data.dps);
      assert.deepEqual(commands, [{ '3': false }]);
    } finally {
      await fake.stop();
    }
  });

  it('is set by a person from the watch, on the outlet the voice assistant uses', async () => {
    await away.set(true, T0);
    assert.deepEqual([on, away.outSince(), ons], [true, T0, [T0]]);
    await away.set(true, T0 + 60);
    await away.check(T0 + 65);
    assert.deepEqual([away.outSince(), ons], [T0, [T0]], 'said twice: one command, the first time holds');
    await away.set(false, T0 + 3600);
    assert.deepEqual([on, away.outSince(), away.backTs(), offs], [false, null, T0 + 3600, [T0 + 3600]]);
    await away.check(T0 + 3610);
    assert.deepEqual(events(), [[T0, T0 + 3600, 'watch']], 'one event, not a second one from the switch');
    await away.set(true, T0 + 7200);
    motion = T0 + 7200 + LEAVING_SEC;
    await away.check(motion);
    assert.deepEqual([on, away.outSince()], [false, null], 'forgotten, motion ends it as ever');
  });

  it('takes "we are at home" from who never left, without a command to the strip', async () => {
    await away.set(false, T0);
    assert.deepEqual([away.outSince(), away.backTs(), offs], [null, T0, []]);
    assert.deepEqual(events(), [], 'no absence has ended');
    // The switch not read yet, or on and not seen yet: made sure of.
    on = null;
    await away.set(false, T0 + 60);
    assert.deepEqual([away.backTs(), offs], [T0 + 60, [T0 + 60]]);
  });

  it('set from the watch: changes nothing when the strip does not answer', async () => {
    failing = true;
    await assert.rejects(away.set(true, T0));
    assert.equal(away.outSince(), null);
    failing = false;
    await away.set(true, T0 + 10);
    failing = true;
    await assert.rejects(away.set(false, T0 + 20));
    assert.equal(away.outSince(), T0 + 10);
    assert.deepEqual(events(), []);
  });

  it('going out again with the switch still on from an absence that motion had ended', async () => {
    on = true;
    await away.check(T0);
    motion = T0 + 3600;
    failing = true;
    await away.check(T0 + 3600);
    failing = false;
    await away.set(true, T0 + 3700);
    assert.equal(away.outSince(), T0 + 3700);
    assert.deepEqual(events(), [[T0, T0 + 3600, 'motion']]);
  });

  it('by itself never switches it on', async () => {
    for (let t = T0; t < T0 + 86_400; t += 600) {
      on = t % 7200 < 3600;
      motion = t;
      await away.check(t);
    }
    assert.deepEqual(ons, []);
  });

  it('survives a new start of the app', async () => {
    on = true;
    await away.check(T0);
    away = build();
    assert.equal(away.outSince(), T0);
    on = null;
    await away.check(T0 + 3600);
    assert.equal(away.outSince(), T0, 'the strip not read yet: the last state holds');
    on = true;
    await away.check(T0 + 3660);
    assert.equal(away.outSince(), T0);
  });
});
