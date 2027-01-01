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
  let mails: { subject: string; text: string }[];
  let away: AwaySwitch;
  let q: PresenceQuestion;

  const build = () =>
    new PresenceQuestion({
      db,
      radiator: { getSettings: () => SETTINGS, status: () => ({ running: heating ? { reason: heating } : null }) as never },
      away,
      lastMotion: () => motion,
      notifier: { send: async (subject, text) => void mails.push({ subject, text }) },
      log: silentLogger,
    });
  /** The app's clock, once a minute, up to `to`. */
  const run = async (from: number, to: number) => {
    for (let t = from; t <= to; t += 60) await q.tick(t);
  };

  beforeEach(() => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-question-')), 'q.db'));
    [motion, heating, mails] = [null, 'window', []];
    let on = false;
    away = new AwaySwitch({ db, strip: { awayOn: () => on, turnOnAway: async () => (on = true), turnOffAway: async () => (on = false) }, lastMotion: () => motion, log: silentLogger });
    q = build();
  });

  it('asks an hour after the last motion, once in the window', async () => {
    motion = EVENING + 600;
    await run(EVENING, motion + 3599);
    assert.deepEqual([mails.length, q.pending(motion + 3599)], [0, null]);
    await run(motion + 3600, EVENING + 3 * 3600);
    assert.equal(mails.length, 1);
    assert.equal(mails[0]!.subject, 'siete in casa?');
    assert.match(mails[0]!.text, /dalle 18:40 non ci entra nessuno/);
    assert.match(mails[0]!.text, /al più tardi alle 20:40/, 'two hours after the last motion, as the routine does');
    assert.deepEqual(q.pending(EVENING + 2 * 3600), { ts: motion + 3600, lastSeen: motion });
    assert.equal(q.pending(EVENING + 3 * 3600), null, 'the window is over');
    assert.deepEqual(listEvents(db, 0, EVENING + 86_400, ['presence_asked']).map((e) => [e.ts, e.data]), [[motion + 3600, { lastSeen: motion }]]);
  });

  it('gives the window an hour: nobody is asked at dawn because they slept', async () => {
    const dawn = at('2026-12-16T07:00');
    motion = dawn - 4 * 3600;
    await run(dawn, dawn + 3599);
    assert.equal(mails.length, 0);
    await run(dawn + 3600, dawn + 7200);
    assert.equal(mails.length, 1);
    assert.match(mails[0]!.text, /al più tardi alle 09:00/, 'the end of the window comes first');
  });

  it('does not ask when the answer changes nothing', async () => {
    motion = EVENING - 600;
    heating = null;
    await run(EVENING, EVENING + 7200);
    heating = 'boost';
    await run(EVENING, EVENING + 7200);
    heating = 'window';
    await away.set(true, EVENING);
    await run(EVENING, EVENING + 7200);
    await run(at('2026-12-16T12:00'), at('2026-12-16T14:00'));
    assert.deepEqual(mails, []);
  });

  it('is answered by "at home", by "out", and by who walks into the bathroom', async () => {
    const ask = async (day: number) => {
      const start = EVENING + day * 86_400;
      motion = start;
      await run(start, start + 3600);
      assert.notEqual(q.pending(start + 3660), null, `day ${day}`);
      return start + 3700;
    };
    let t = await ask(0);
    await away.set(false, t);
    assert.equal(q.pending(t), null);
    assert.equal(away.backTs(), t, 'as if seen: the routine goes on for two hours more');
    await run(t, EVENING + 3 * 3600 - 60);
    assert.equal(mails.length, 1, 'not asked again in the same window');

    t = await ask(1);
    await away.set(true, t);
    assert.equal(q.pending(t), null);
    await away.set(false, t + 600);
    assert.equal(q.pending(t + 600), null);

    t = await ask(2);
    motion = t;
    assert.equal(q.pending(t), null);
    assert.equal(mails.length, 3);
  });

  it('survives a new start of the app without asking twice', async () => {
    motion = EVENING;
    await run(EVENING, EVENING + 3600);
    q = build();
    assert.notEqual(q.pending(EVENING + 3700), null);
    await run(EVENING + 3700, EVENING + 7200);
    assert.equal(mails.length, 1);
  });

  it('asks also when nobody has ever been seen', async () => {
    await run(EVENING, EVENING + 3600);
    assert.match(mails[0]!.text, /non ci è ancora entrato nessuno/);
    assert.deepEqual(q.pending(EVENING + 3600), { ts: EVENING + 3600, lastSeen: null });
  });
});
