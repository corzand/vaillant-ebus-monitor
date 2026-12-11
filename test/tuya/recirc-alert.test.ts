import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger } from '../../src/log.ts';
import type { Notifier } from '../../src/notify/notifier.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';
import { RECIRC_DEVICE, storePlugReading } from '../../src/tuya/reader.ts';
import { RecircAlert } from '../../src/tuya/recirc-alert.ts';

const T0 = 1_796_987_700;

describe('RecircAlert', () => {
  let db: Db;
  let mails: string[];
  let alert: RecircAlert;
  const notifier: Notifier = { send: async (subject) => void mails.push(subject) };
  /** Stores a reading for minute `m` (from T0) and runs the check one second later. */
  const minute = async (m: number, powerW: number) => {
    storePlugReading(db, RECIRC_DEVICE, T0 + m * 60, { powerW, voltageV: 235, currentA: powerW / 235 });
    return alert.check(T0 + m * 60 + 1);
  };

  beforeEach(() => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-recirc-')), 'r.db'));
    mails = [];
    alert = new RecircAlert(db, notifier, silentLogger);
  });

  it('stays quiet for the normal 5-minute runs', async () => {
    for (let m = 0; m < 60; m++) await minute(m, m % 30 < 5 ? 12 : 0);
    assert.deepEqual(mails, []);
    assert.equal(listEvents(db, 0, T0 + 3600).length, 0);
  });

  it('alerts once at 20 minutes, then once when the pump stops', async () => {
    const results = [];
    for (let m = 0; m < 45; m++) results.push(await minute(m, 12));
    assert.deepEqual(results[18], { action: 'none' });
    assert.deepEqual(results[19], { action: 'alerted', start: T0 });
    assert.deepEqual(mails, ['ricircolo acceso da 20 minuti']);
    assert.deepEqual(await minute(45, 0), { action: 'closed', start: T0, end: T0 + 45 * 60 });
    await minute(46, 0);
    assert.deepEqual(mails, ['ricircolo acceso da 20 minuti', 'ricircolo spento dopo 45 minuti']);
    const [event] = listEvents(db, 0, T0 + 7200);
    assert.equal(event!.kind, 'recirc_long');
    assert.equal(event!.tsEnd, T0 + 45 * 60);
  });

  it('does not alert twice after a restart and closes the run later', async () => {
    for (let m = 0; m < 25; m++) await minute(m, 12);
    alert = new RecircAlert(db, notifier, silentLogger); // the app restarts
    for (let m = 25; m < 30; m++) await minute(m, 12);
    assert.equal(mails.length, 1);
    await minute(30, 0);
    assert.equal(mails.length, 2);
  });

  it('neither alerts nor closes while the plug does not answer', async () => {
    for (let m = 0; m < 21; m++) await minute(m, 12);
    assert.equal(mails.length, 1);
    // No readings for 10 minutes: the pump state is unknown.
    for (let m = 21; m < 31; m++) assert.deepEqual(await alert.check(T0 + m * 60 + 1), { action: 'none' });
    assert.equal(mails.length, 1);
  });

  it('treats a new long run after a stop as a new alert', async () => {
    for (let m = 0; m < 21; m++) await minute(m, 12);
    await minute(21, 0);
    for (let m = 40; m < 61; m++) await minute(m, 12);
    assert.deepEqual(mails, ['ricircolo acceso da 20 minuti', 'ricircolo spento dopo 21 minuti', 'ricircolo acceso da 20 minuti']);
  });
});
