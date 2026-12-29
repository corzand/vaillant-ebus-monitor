import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_PER_DAY, OutletGuard } from '../../src/control/outlet-guard.ts';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';
import type { PlugStatus } from '../../src/tuya/reader.ts';

const T0 = 1_798_552_800;

describe('OutletGuard', () => {
  let db: Db;
  let mails: string[];
  let guard: OutletGuard;
  /** The outlet of the water heater, and what the strip does with a command. */
  let on: boolean;
  let fault: number;
  let obeys: boolean | 'throws';
  let commands: number;
  let status: PlugStatus;

  const strip = {
    waterHeaterState: async () => ({ on, fault }),
    turnOnWaterHeater: async () => {
      commands++;
      if (obeys === 'throws') throw new Error('power strip: no answer in 3000 ms');
      if (obeys) on = true;
      return on;
    },
  };
  const build = () => new OutletGuard({ db, reader: { status: () => status }, strip, notifier: { send: async (subject) => void mails.push(subject) }, log: silentLogger });
  /** The reading of minute `m`, then the check. */
  const minute = (m: number) => {
    status = { lastReadingTs: T0 + m * 60, lastReading: { powerW: on ? 2 : 0, voltageV: 229, currentA: null, on }, failuresInARow: 0, lastError: null };
    return guard.check(T0 + m * 60 + 1);
  };

  beforeEach(() => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-guard-')), 'g.db'));
    mails = [];
    on = true;
    fault = 0;
    obeys = true;
    commands = 0;
    status = { lastReadingTs: null, lastReading: null, failuresInARow: 0, lastError: null };
    guard = build();
  });

  it('does nothing while the outlet is on, before the first reading and for one reading off', async () => {
    assert.equal(await guard.check(T0), 'none');
    for (let m = 0; m < 5; m++) assert.equal(await minute(m), 'none');
    on = false;
    assert.equal(await minute(5), 'none');
    on = true;
    assert.equal(await minute(6), 'none');
    on = false;
    assert.equal(await minute(7), 'none', 'the count starts again');
    assert.deepEqual([commands, mails], [0, []]);
  });

  it('switches it on again at the second reading, with an email and an event', async () => {
    on = false;
    await minute(0);
    assert.equal(await minute(1), 'on_again');
    assert.equal(commands, 1);
    assert.deepEqual(mails, ["bollitore: presa spenta, l'ho riaccesa"]);
    const [event] = listEvents(db, 0, T0 + 3600, ['dhw_outlet']);
    assert.deepEqual([event!.ts, event!.tsEnd], [T0, T0 + 61]);
    assert.equal(await minute(2), 'none');
  });

  it('does not count the same reading twice, nor act on an old one', async () => {
    on = false;
    await minute(0);
    assert.equal(await guard.check(T0 + 30), 'none');
    status = { ...status, lastReadingTs: T0 + 60 };
    assert.equal(await guard.check(T0 + 600), 'none');
    assert.equal(commands, 0);
  });

  it('sends no command when the outlet has come back in the meantime', async () => {
    on = false;
    await minute(0);
    status = { ...status, lastReadingTs: T0 + 60 };
    on = true;
    assert.equal(await guard.check(T0 + 61), 'none');
    assert.equal(commands, 0);
  });

  it('tries again every minute when the command fails, with one email, then says it is on', async () => {
    on = false;
    obeys = 'throws';
    await minute(0);
    for (let m = 1; m < 6; m++) assert.equal(await minute(m), 'failed');
    obeys = false;
    assert.equal(await minute(6), 'failed');
    assert.equal(commands, 6);
    assert.deepEqual(mails, ['bollitore: la presa è spenta']);
    obeys = true;
    assert.equal(await minute(7), 'on_again');
    assert.deepEqual(mails, ['bollitore: la presa è spenta', "bollitore: presa spenta, l'ho riaccesa"]);
  });

  it('leaves it off, and says so once, when the strip reports a fault', async () => {
    on = false;
    fault = 4;
    for (let m = 0; m < 10; m++) await minute(m);
    assert.deepEqual([commands, mails], [0, ['bollitore: la presa è spenta']]);
  });

  it(`stops after ${MAX_PER_DAY} times in 24 hours, also across a restart, and starts again the day after`, async () => {
    for (let i = 0; i < MAX_PER_DAY; i++) {
      on = false;
      await minute(i * 10);
      assert.equal(await minute(i * 10 + 1), 'on_again');
    }
    guard = build();
    on = false;
    mails = [];
    await minute(60);
    for (let m = 61; m < 70; m++) assert.equal(await minute(m), 'limit');
    assert.equal(commands, MAX_PER_DAY);
    assert.deepEqual(mails, ['bollitore: la presa è spenta']);
    assert.equal(await minute(24 * 60 + 5), 'on_again');
  });
});
