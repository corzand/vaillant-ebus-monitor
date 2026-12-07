import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import type { Catalog } from '../../src/catalog/types.ts';
import {
  EbusctlZoneModeWriter,
  MAX_ATTEMPTS,
  MAX_RESTORE_WRITES,
  OFF_SEC,
  RestartTest,
  type ZoneMode,
  type ZoneModeWriter,
} from '../../src/control/restart-test.ts';
import { EbusdClient } from '../../src/ebusd/client.ts';
import type { Notifier } from '../../src/notify/notifier.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';
import { Store } from '../../src/store/store.ts';
import { FakeEbusd } from '../support/fake-ebusd.ts';

const CATALOG: Catalog = {
  compressorModulation: { group: 'process', label: 'Mod', unit: '%', source: { circuit: 'hmu', message: 'M' }, verified: true },
  electricPower: { group: 'process', label: 'P', unit: 'kW', source: { circuit: 'hmu', message: 'P' }, verified: true },
  flowTemp: { group: 'process', label: 'F', unit: '°C', source: { circuit: 'hmu', message: 'F' }, verified: true },
  flowSetpoint: { group: 'process', label: 'S', unit: '°C', source: { circuit: '700', message: 'S' }, verified: true },
  outdoorTemp: { group: 'process', label: 'O', unit: '°C', source: { circuit: 'hmu', message: 'O' }, verified: true },
};

/** 24 Nov 2026, 13:05 in Italy (UTC+1). */
const DAY1 = Date.UTC(2026, 10, 24, 12, 5) / 1000;
const DAY = 86_400;
const SHUTDOWN = 15;

describe('RestartTest', () => {
  const fake = new FakeEbusd();
  let url = '';
  let dir = '';
  let db: Db;
  let clock = DAY1;
  let writes: ZoneMode[] = [];
  let mails: { subject: string; text: string }[] = [];
  /** Makes the writes fail: 'throw' = ebusctl error, 'ignored' = "done" but the mode does not change. */
  let failWrite: false | 'throw' | 'ignored' = false;

  // Writing updates the fake controller, like the real one.
  const writer: ZoneModeWriter = {
    async setZone1Mode(mode) {
      if (failWrite === 'throw') throw new Error('ebusctl "write -c 700 Z1OpMode": ERR: arbitration lost');
      writes.push(mode);
      if (failWrite !== 'ignored') fake.set('700', 'Z1OpMode', { value: mode });
    },
  };
  const notifier: Notifier = { send: async (subject, text) => void mails.push({ subject, text }) };
  const restartTest = () => new RestartTest({ db, ebusd: new EbusdClient(url, 500), writer, notifier, log: () => {}, clock: () => clock });
  const insert = db_insert();
  const mode = (value: string) => fake.set('700', 'Z1OpMode', { value });
  /** The latest minute reading: compressor stopped, 22 °C requested, 10 °C outside, unless overridden. */
  const reading = (over: { modulation?: number; power?: number; setpoint?: number; outdoor?: number; age?: number } = {}) =>
    insert(db, clock - (over.age ?? 60), over.modulation ?? 0, over.power ?? 0, over.setpoint ?? 22, over.outdoor ?? 10);
  const tests = () => listEvents(db, 0, 2e9, ['restart_test']).reverse();

  before(async () => {
    url = await fake.start();
  });
  after(() => fake.stop());
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'restart-'));
    db = openDb(join(dir, 'test.db'));
    new Store(db, CATALOG, new TimeKeeper(() => true), { maxPendingSec: 60 });
    clock = DAY1;
    writes = [];
    mails = [];
    failWrite = false;
    mode('day');
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('switching the zone off', () => {
    it('switches ZONE 1 off at 13:05 and records the conditions', async () => {
      reading();
      const result = await restartTest().tick(SHUTDOWN);
      assert.deepEqual(result, { action: 'started', ok: true });
      assert.deepEqual(writes, ['off']);
      const [test] = tests();
      assert.equal(test?.ts, DAY1);
      assert.equal(test?.tsEnd, null);
      assert.deepEqual(test?.data, { outdoorTemp: 10, flowTemp: 24, flowSetpoint: 22 });
      assert.deepEqual(mails, []);
    });

    it('does nothing before 13:00 or from 15:00', async () => {
      for (const t of [DAY1 - 6 * 60, DAY1 + 115 * 60]) {
        clock = t;
        reading();
        assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'idle', reason: 'outside the start window' });
      }
      assert.deepEqual(writes, []);
    });

    const skipped: [string, Parameters<typeof reading>[0], string][] = [
      ['the compressor is running', { modulation: 1, power: 0.5 }, 'compressor running or unknown'],
      ['the circuit asks for no heat (summer shutdown)', { setpoint: 0 }, 'no heat request'],
      ['it is less than 1 °C below the shutdown threshold', { outdoor: 14.5 }, 'too warm outside, or unknown'],
      ['the latest reading is older than 3 minutes', { age: 240 }, 'no recent reading'],
    ];
    for (const [when, over, reason] of skipped) {
      it(`waits when ${when}`, async () => {
        reading(over);
        assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'idle', reason });
        assert.deepEqual(writes, []);
      });
    }

    it('does not touch a mode other than day', async () => {
      mode('auto');
      reading();
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'idle', reason: 'zone 1 mode is auto, not day' });
      assert.deepEqual(writes, []);
    });

    it('does not write when the mode cannot be read', async () => {
      fake.remove('700', 'Z1OpMode');
      reading();
      assert.equal((await restartTest().tick(SHUTDOWN)).action, 'idle');
      assert.deepEqual(writes, []);
    });

    it('tests at most once a day', async () => {
      reading();
      await restartTest().tick(SHUTDOWN);
      clock = DAY1 + OFF_SEC;
      await restartTest().tick(SHUTDOWN);
      clock = DAY1 + 110 * 60; // 14:55, zone back on
      reading();
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'idle', reason: 'already tested today' });
      assert.deepEqual(writes, ['off', 'day']);
    });

    it('stores the test before writing, so that a stop right after the write still restores the zone', async () => {
      let storedBeforeWrite: (number | null)[] = [];
      const checking: ZoneModeWriter = {
        async setZone1Mode(mode) {
          storedBeforeWrite = tests().map((t) => t.tsEnd);
          fake.set('700', 'Z1OpMode', { value: mode });
        },
      };
      reading();
      await new RestartTest({ db, ebusd: new EbusdClient(url, 500), writer: checking, notifier, log: () => {}, clock: () => clock }).tick(SHUTDOWN);
      assert.deepEqual(storedBeforeWrite, [null]);
    });

    it('emails when the switch-off fails, checks again at the restore time, and tries again another day', async () => {
      failWrite = 'throw';
      reading();
      const result = await restartTest().tick(SHUTDOWN);
      assert.equal(result.action, 'started');
      assert.equal((result as { ok: boolean }).ok, false);
      const [test] = tests();
      assert.equal(test?.tsEnd, null);
      assert.match(String((test?.data as { failed: string }).failed), /arbitration lost/);
      assert.deepEqual(mails.map((m) => m.subject), ['prova di ripartenza: scrittura non riuscita']);
      assert.match(mails[0]!.text, /risulta ancora su Giorno: non devi fare nulla\./);
      assert.match(mails[0]!.text, /Alle 14:50 lo ricontrollo e, se è su Spento, lo rimetto su Giorno\. La prova la ripeto un altro giorno\./);

      failWrite = false;
      clock = DAY1 + OFF_SEC;
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'restored', how: 'found' });
      assert.deepEqual(writes, []);
      clock = DAY1 + DAY;
      reading();
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'started', ok: true });
      assert.equal(mails.length, 1);
    });

    it('undoes a switch-off that lands after it was reported as failed, and counts the test', async () => {
      failWrite = 'throw';
      reading();
      await restartTest().tick(SHUTDOWN);
      mode('off'); // the queued write reaches the controller later
      failWrite = false;
      clock = DAY1 + OFF_SEC;
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'restored', how: 'written' });
      assert.deepEqual(writes, ['day']);
      const data = tests()[0]?.data as { failed?: string; offLate?: boolean };
      assert.equal(data.failed, undefined);
      assert.equal(data.offLate, true);
    });
  });

  describe('setting the zone back to day', () => {
    beforeEach(async () => {
      reading();
      await restartTest().tick(SHUTDOWN);
      writes = [];
    });

    it('waits 1 h 45, then writes day and reads it back', async () => {
      clock = DAY1 + OFF_SEC - 60;
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'waiting', restoreAt: DAY1 + OFF_SEC });
      clock = DAY1 + OFF_SEC;
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'restored', how: 'written' });
      assert.deepEqual(writes, ['day']);
      const [test] = tests();
      assert.equal(test?.tsEnd, DAY1 + OFF_SEC);
      assert.equal((test?.data as { restore: string }).restore, 'written');
      assert.deepEqual(mails, []);
    });

    it('leaves alone a mode changed on the display', async () => {
      mode('night');
      clock = DAY1 + OFF_SEC;
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'restored', how: 'found' });
      assert.deepEqual(writes, []);
      assert.deepEqual(tests()[0]?.data, { outdoorTemp: 10, flowTemp: 24, flowSetpoint: 22, restore: 'found', modeFound: 'night' });
    });

    it('restores after a restart of the app (the state is in the database)', async () => {
      clock = DAY1 + 3 * 3600; // the app was down when the restore was due
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'restored', how: 'written' });
      assert.deepEqual(writes, ['day']);
    });

    it('retries, emails 15 minutes after the due time, and emails again once fixed', async () => {
      failWrite = 'throw';
      for (const minutes of [0, 5, 10]) {
        clock = DAY1 + OFF_SEC + minutes * 60;
        assert.equal((await restartTest().tick(SHUTDOWN)).action, 'restore_failed');
      }
      assert.equal(mails.length, 0);
      clock = DAY1 + OFF_SEC + 15 * 60;
      await restartTest().tick(SHUTDOWN);
      clock = DAY1 + OFF_SEC + 20 * 60;
      await restartTest().tick(SHUTDOWN);
      assert.deepEqual(mails.map((m) => m.subject), ['URGENTE: la ZONE 1 è ancora su Spento']);
      assert.match(mails[0]!.text, /Rimettila su Giorno dal display/);

      failWrite = false;
      clock = DAY1 + OFF_SEC + 25 * 60;
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'restored', how: 'written' });
      assert.deepEqual(mails.map((m) => m.subject), ['URGENTE: la ZONE 1 è ancora su Spento', 'ZONE 1 di nuovo a posto']);
    });

    it(`stops writing after ${MAX_RESTORE_WRITES} unsuccessful writes, but keeps checking`, async () => {
      failWrite = 'ignored';
      for (let i = 0; i < MAX_RESTORE_WRITES + 3; i++) {
        clock = DAY1 + OFF_SEC + i * 300;
        await restartTest().tick(SHUTDOWN);
      }
      assert.equal(writes.length, MAX_RESTORE_WRITES);
      mode('day'); // set on the display
      clock += 300;
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'restored', how: 'found' });
      assert.deepEqual(mails.map((m) => m.subject), ['URGENTE: la ZONE 1 è ancora su Spento', 'ZONE 1 di nuovo a posto']);
    });

    it('does not write when the mode cannot be read at the restore', async () => {
      fake.remove('700', 'Z1OpMode');
      clock = DAY1 + OFF_SEC;
      assert.equal((await restartTest().tick(SHUTDOWN)).action, 'restore_failed');
      assert.deepEqual(writes, []);
    });
  });

  describe('the series', () => {
    /** One test day: off at 13:05, back at 14:50, compressor 10 minutes later for `minutes` at `kw` after the ramp. */
    async function testDay(day: number, kw: number | null, minutes = 40): Promise<void> {
      clock = DAY1 + day * DAY;
      reading();
      assert.equal((await restartTest().tick(SHUTDOWN)).action, 'started');
      clock += OFF_SEC;
      assert.equal((await restartTest().tick(SHUTDOWN)).action, 'restored');
      const restoredAt = clock;
      for (let m = 0; m <= 60; m++) {
        const on = kw !== null && m >= 10 && m < 10 + minutes;
        const ramp = m < 16;
        insert(db, restoredAt + m * 60, on ? (ramp ? 30 : 1) : 0, on ? (ramp ? 1 : kw) : 0, 22, 10);
      }
      clock = restoredAt + 61 * 60;
    }

    it('ends after three restarts with a summary email, and never starts again', async () => {
      await testDay(0, 0.5);
      await testDay(1, 0.3);
      await testDay(2, 0.3);
      const result = await restartTest().tick(SHUTDOWN);
      assert.deepEqual(result, { action: 'finished', restarts: 3, low: 2 });
      assert.deepEqual(mails.map((m) => m.subject), ['prova di ripartenza conclusa: regime basso in 2 ripartenze su 3']);
      const lines = mails[0]!.text.split('\n');
      assert.equal(lines[1], '- mar 24/11, Spento dalle 13:05 alle 14:50, esterna 10,0 °C, richiesta 22,0 °C: ripartita alle 15:00, regime normale, 0,5 kW a regime (modulazione massima all\'avvio 30 %)');
      assert.match(lines[2]!, /regime basso, 0,3 kW a regime/);
      assert.match(mails[0]!.text, /Risultato misto/);

      clock = DAY1 + 3 * DAY;
      reading();
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'idle', reason: 'finished' });
      assert.deepEqual(writes, ['off', 'day', 'off', 'day', 'off', 'day']);
    });

    it('does not count a restart cycle too short to judge, and says so in the summary', async () => {
      await testDay(0, 0.3);
      await testDay(1, 0.3, 15); // 15 minutes: no steady minutes after the ramp
      await testDay(2, 0.5);
      await testDay(3, 0.3);
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'finished', restarts: 3, low: 2 });
      assert.deepEqual(mails.map((m) => m.subject), ['prova di ripartenza conclusa: regime basso in 2 ripartenze su 3']);
      assert.match(mails[0]!.text, /ciclo troppo corto per giudicare il regime/);
      assert.match(mails[0]!.text, /Una ripartenza ha avuto un ciclo troppo breve per giudicare il regime/);
    });

    it('waits for the end of the restart cycle before the summary', async () => {
      await testDay(0, 0.3);
      await testDay(1, 0.3);
      clock = DAY1 + 2 * DAY;
      reading();
      await restartTest().tick(SHUTDOWN);
      clock += OFF_SEC;
      await restartTest().tick(SHUTDOWN);
      // Running since 10 minutes after the restore, not finished yet.
      for (let m = 0; m <= 40; m++) insert(db, clock + m * 60, m >= 10 ? 1 : 0, m >= 10 ? 0.3 : 0, 22, 10);
      clock += 41 * 60;
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'idle', reason: 'waiting for the result of the last test' });
      assert.deepEqual(mails, []);
    });

    it(`gives up after ${MAX_ATTEMPTS} days without a restart`, async () => {
      for (let day = 0; day < MAX_ATTEMPTS; day++) await testDay(day, null);
      clock += 3 * 3600; // no start within 3 hours of the last restore
      assert.deepEqual(await restartTest().tick(SHUTDOWN), { action: 'finished', restarts: 0, low: 0 });
      assert.deepEqual(mails.map((m) => m.subject), ['prova di ripartenza conclusa, senza ripartenze giudicabili']);
      assert.match(mails[0]!.text, /nessuna ripartenza entro 3 ore/);
    });
  });
});

describe('EbusctlZoneModeWriter', () => {
  it('sends exactly the zone 1 mode write, and nothing but off or day', async () => {
    const received: string[] = [];
    const server = createServer((socket) => {
      socket.on('data', (chunk) => {
        received.push(chunk.toString());
        socket.write('done\n\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const writer = new EbusctlZoneModeWriter('127.0.0.1', (server.address() as AddressInfo).port, 2000);
      await writer.setZone1Mode('off');
      await writer.setZone1Mode('day');
      await assert.rejects(writer.setZone1Mode('night' as ZoneMode), /refused/);
      assert.deepEqual(received, ['write -c 700 Z1OpMode off\n', 'write -c 700 Z1OpMode day\n']);
    } finally {
      server.close();
    }
  });
});

function db_insert() {
  return (db: Db, ts: number, modulation: number, power: number, setpoint: number, outdoor: number) =>
    db
      .prepare('INSERT INTO process (ts, compressorModulation, electricPower, flowTemp, flowSetpoint, outdoorTemp) VALUES (?, ?, ?, ?, ?, ?)')
      .run(ts, modulation, power, 24, setpoint, outdoor);
}
