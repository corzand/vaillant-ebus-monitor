import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AwaySwitch } from '../../src/control/away.ts';
import { PresenceQuestion } from '../../src/control/presence-question.ts';
import { silentLogger } from '../../src/log.ts';
import { DEFAULT_SETTINGS, type RadiatorSettings } from '../../src/radiator/settings.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';

const at = (local: string) => Date.parse(`${local}:00+01:00`) / 1000;
// A Wednesday: 07:00–09:00 heats ahead, 18:30–21:30 only with somebody seen within 2 hours.
const SETTINGS: RadiatorSettings = {
  ...DEFAULT_SETTINGS,
  enabled: true,
  workdays: [{ fromMin: 420, toMin: 540, ahead: true }, { fromMin: 1110, toMin: 1290, ahead: false }],
  awaySec: 6 * 3600,
  presentSec: 2 * 3600,
};
const EVENING = at('2026-12-16T18:30');

describe('PresenceQuestion', () => {
  let db: Db;
  let motion: number | null;
  let heating: 'window' | 'boost' | null;
  let away: AwaySwitch;
  let q: PresenceQuestion;

  const build = () =>
    new PresenceQuestion({
      db,
      radiator: { getSettings: () => SETTINGS, status: () => ({ running: heating ? { reason: heating } : null }) as never },
      away,
      lastMotion: () => motion,
      log: silentLogger,
    });
  /** The app's clock, once a minute, up to `to`. */
  const run = (from: number, to: number) => {
    for (let t = from; t <= to; t += 60) q.tick(t);
  };
  const asked = () => listEvents(db, 0, EVENING + 30 * 86_400, ['presence_asked']).map((e) => [e.ts, e.data]);

  beforeEach(() => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-question-')), 'q.db'));
    [motion, heating] = [null, 'window'];
    let on = false;
    away = new AwaySwitch({ db, strip: { awayOn: () => on, turnOnAway: async () => (on = true), turnOffAway: async () => (on = false) }, lastMotion: () => motion, log: silentLogger });
    q = build();
  });

  it('asks an hour after the last motion, once in the window', () => {
    motion = EVENING + 600;
    run(EVENING, motion + 3599);
    assert.deepEqual([asked(), q.pending(motion + 3599)], [[], null]);
    run(motion + 3600, EVENING + 3 * 3600);
    assert.deepEqual(q.pending(EVENING + 2 * 3600), { ts: motion + 3600, lastSeen: motion });
    assert.equal(q.pending(EVENING + 3 * 3600), null, 'the window is over');
    assert.deepEqual(asked(), [[motion + 3600, { lastSeen: motion }]]);
  });

  it('gives the window an hour: nobody is asked at dawn because they slept', () => {
    const dawn = at('2026-12-16T07:00');
    motion = dawn - 4 * 3600;
    run(dawn, dawn + 3599);
    assert.deepEqual(asked(), []);
    run(dawn + 3600, dawn + 7200);
    assert.deepEqual(asked(), [[dawn + 3600, { lastSeen: motion }]]);
  });

  it('does not ask when the answer changes nothing', async () => {
    motion = EVENING - 600;
    heating = null;
    run(EVENING, EVENING + 7200);
    heating = 'boost';
    run(EVENING, EVENING + 7200);
    heating = 'window';
    await away.set(true, EVENING);
    run(EVENING, EVENING + 7200);
    run(at('2026-12-16T12:00'), at('2026-12-16T14:00'));
    assert.deepEqual(asked(), []);
  });

  it('is answered by "at home", by "out", and by who walks into the bathroom', async () => {
    const ask = async (day: number) => {
      const start = EVENING + day * 86_400;
      motion = start;
      run(start, start + 3600);
      assert.notEqual(q.pending(start + 3660), null, `day ${day}`);
      return start + 3700;
    };
    let t = await ask(0);
    await away.set(false, t);
    assert.equal(q.pending(t), null);
    assert.equal(away.backTs(), t, 'as if seen: the routine goes on for two hours more');
    run(t, EVENING + 3 * 3600 - 60);
    assert.equal(asked().length, 1, 'not asked again in the same window');

    t = await ask(1);
    await away.set(true, t);
    assert.equal(q.pending(t), null);
    await away.set(false, t + 600);
    assert.equal(q.pending(t + 600), null);

    t = await ask(2);
    motion = t;
    assert.equal(q.pending(t), null);
    assert.equal(asked().length, 3);
  });

  it('survives a new start of the app without asking twice', () => {
    motion = EVENING;
    run(EVENING, EVENING + 3600);
    q = build();
    assert.notEqual(q.pending(EVENING + 3700), null);
    run(EVENING + 3700, EVENING + 7200);
    assert.equal(asked().length, 1);
  });

  it('tells the watch when to look again, as seldom as it can', () => {
    motion = EVENING - 2 * 3600;
    heating = null;
    // At noon the evening's question is more than six hours away; the hours may change meanwhile.
    assert.equal(q.checkSec(at('2026-12-16T12:00')), 6 * 3600);
    assert.equal(q.checkSec(at('2026-12-16T17:00')), 2.5 * 3600 + 30, 'an hour into the window');
    motion = EVENING + 1200;
    assert.equal(q.checkSec(EVENING + 1500), 3300 + 30, 'an hour after the last motion');
    assert.equal(q.checkSec(motion + 3600 + 60), 300, 'due, and the radiator is not heating now');
    heating = 'window';
    q.tick(motion + 3600);
    assert.deepEqual([q.checkSec(motion + 3660), q.checkSec(motion + 3600 + 900)], [60, 300], 'an answer is waited for');
    motion += 3700;
    assert.equal(q.checkSec(motion), 6 * 3600, 'asked already: not again in this window');
  });

  it('lets the watch sleep while nothing can be asked', async () => {
    motion = EVENING;
    await away.set(true, EVENING);
    assert.equal(q.checkSec(EVENING + 1800), 3600);
    await away.set(false, EVENING + 1800);
    // Seen in the last hour of the window: the next one comes first.
    motion = EVENING + 2 * 3600 + 600;
    assert.equal(q.checkSec(motion), 6 * 3600);
    SETTINGS.enabled = false;
    assert.equal(q.checkSec(EVENING), 6 * 3600);
    SETTINGS.enabled = true;
  });

  it('asks also when nobody has ever been seen', () => {
    run(EVENING, EVENING + 3600);
    assert.deepEqual(q.pending(EVENING + 3600), { ts: EVENING + 3600, lastSeen: null });
  });
});
