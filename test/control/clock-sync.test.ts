import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClockSync, EbusctlClockWriter, formatController, parseController, type ClockWriter } from '../../src/control/clock-sync.ts';
import { EbusdClient } from '../../src/ebusd/client.ts';
import type { Notifier } from '../../src/notify/notifier.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';
import { FakeEbusd } from '../support/fake-ebusd.ts';

// 14 Nov 2026 22:30:00 UTC = 23:30:00 in Italy (winter time).
const NOW = Date.UTC(2026, 10, 14, 22, 30, 0) / 1000;

describe('controller date and time format', () => {
  it('converts the controller local time to UTC and back, in winter and summer time', () => {
    assert.equal(parseController('14.11.2026', '23:30:00'), NOW);
    assert.deepEqual(formatController(NOW), { date: '14.11.2026', time: '23:30:00' });
    const summer = Date.UTC(2026, 6, 1, 10, 0, 0) / 1000; // 12:00 in Italy
    assert.equal(parseController('01.07.2026', '12:00:00'), summer);
    assert.deepEqual(formatController(summer), { date: '01.07.2026', time: '12:00:00' });
  });

  it('rejects values that are not a date and a time', () => {
    assert.equal(parseController('-.-.-', '23:30:00'), null);
    assert.equal(parseController('14.11.2026', '-:-:-'), null);
  });
});

describe('ClockSync', () => {
  const fake = new FakeEbusd();
  let url = '';
  let dir = '';
  let db: Db;
  let clock = NOW;
  let writes: string[] = [];
  let mails: string[] = [];
  let failWrite = false;

  // Writing updates the fake controller, like the real one.
  const writer: ClockWriter = {
    async setDateTime(date, time) {
      if (failWrite) throw new Error('ebusctl "write -c 700 Date": ERR: arbitration lost');
      writes.push(`${date} ${time}`);
      fake.set('700', 'Date', { value: date });
      fake.set('700', 'Time', { value: time });
    },
  };
  const notifier: Notifier = { send: async (subject) => void mails.push(subject) };
  const sync = () => new ClockSync({ db, ebusd: new EbusdClient(url, 500), writer, notifier, log: () => {}, clock: () => clock });
  const controllerAt = (date: string, time: string) => {
    fake.set('700', 'Date', { value: date });
    fake.set('700', 'Time', { value: time });
  };

  before(async () => {
    url = await fake.start();
  });
  after(() => fake.stop());
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'clock-'));
    db = openDb(join(dir, 'test.db'));
    clock = NOW;
    writes = [];
    mails = [];
    failWrite = false;
    fake.requests.length = 0;
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('does nothing while the controller is within 10 minutes, and only reads', async () => {
    controllerAt('14.11.2026', '23:21:00');
    assert.deepEqual(await sync().check(), { action: 'none', driftSec: -540 });
    assert.deepEqual(writes, []);
    assert.ok(fake.requests.every((r) => r.method === 'GET'));
  });

  it('sets date and time after a power cut, reads them back, stores an event and sends an email', async () => {
    controllerAt('01.01.2015', '08:05:00'); // factory default after a power cut
    const result = await sync().check();
    assert.equal(result.action, 'set');
    assert.equal(result.action === 'set' && result.ok, true);
    assert.deepEqual(writes, ['14.11.2026 23:30:00']);
    assert.deepEqual(mails, ['orologio della centralina corretto']);
    const events = listEvents(db, 0, NOW + 1, ['clock_set']);
    assert.equal(events.length, 1);
    assert.equal((events[0]!.data as { before: string }).before, '01.01.2015 08:05:00');
  });

  it('makes at most one attempt per 24 hours, also when it failed', async () => {
    controllerAt('01.01.2015', '08:05:00');
    failWrite = true;
    const first = await sync().check();
    assert.equal(first.action === 'set' && first.ok, false);
    assert.deepEqual(mails, ["correzione dell'orologio della centralina NON riuscita"]);

    failWrite = false;
    clock = NOW + 23 * 3600;
    assert.equal((await sync().check()).action, 'skipped');
    assert.deepEqual(writes, []);

    clock = NOW + 24 * 3600;
    controllerAt('15.11.2026', '22:30:00'); // still 1 hour off
    const third = await sync().check();
    assert.equal(third.action === 'set' && third.ok, true);
  });

  it('does not write around midnight', async () => {
    controllerAt('01.01.2015', '08:05:00');
    clock = Date.UTC(2026, 10, 14, 22, 59, 0) / 1000; // 23:59 in Italy
    assert.deepEqual(await sync().check(), { action: 'skipped', reason: 'midnight' });
    assert.deepEqual(writes, []);
  });

  it('does not write when the controller clock cannot be read', async () => {
    fake.remove('700', 'Date');
    fake.set('700', 'Time', { value: '08:05:00' });
    assert.deepEqual(await sync().check(), { action: 'skipped', reason: 'unreadable' });
    assert.deepEqual(writes, []);
  });
});

describe('EbusctlClockWriter', () => {
  let server: Server;
  let port = 0;
  let received: string[] = [];
  let answer = 'done';

  before(async () => {
    server = createServer((socket) => {
      socket.on('data', (chunk) => {
        received.push(chunk.toString());
        socket.write(`${answer}\n\n`);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  beforeEach(() => {
    received = [];
    answer = 'done';
  });

  it('sends exactly the date and time writes of the 700', async () => {
    await new EbusctlClockWriter('127.0.0.1', port).setDateTime('14.11.2026', '23:30:00');
    assert.deepEqual(received, ['write -c 700 Date 14.11.2026\n', 'write -c 700 Time 23:30:00\n']);
  });

  it('fails on an ebusctl error', async () => {
    answer = 'ERR: arbitration lost';
    await assert.rejects(new EbusctlClockWriter('127.0.0.1', port).setDateTime('14.11.2026', '23:30:00'), /arbitration lost/);
    assert.equal(received.length, 1);
  });

  it('refuses anything that is not a date and a time, without connecting', async () => {
    await assert.rejects(new EbusctlClockWriter('127.0.0.1', port).setDateTime('14.11.2026; write -c 700 Hc1HeatCurve 1', '23:30:00'), /invalid/);
    assert.deepEqual(received, []);
  });
});
