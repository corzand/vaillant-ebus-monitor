import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import type { Catalog } from '../../src/catalog/types.ts';
import {
  BEFORE,
  DURING,
  EbusctlHeatingWriter,
  endOf,
  MAX_RESTORE_WRITES,
  ModulationTest,
  RESTORE_ALERT_SEC,
  type HeatingWriter,
  type Setting,
  type SettingValue,
  type TestData,
} from '../../src/control/modulation-test.ts';
import { EbusdClient } from '../../src/ebusd/client.ts';
import type { Notifier } from '../../src/notify/notifier.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';
import { Store } from '../../src/store/store.ts';
import { FakeEbusd } from '../support/fake-ebusd.ts';

const CATALOG: Catalog = {
  compressorModulation: { group: 'process', label: 'Mod', unit: '%', source: { circuit: 'hmu', message: 'M' }, verified: true },
  electricPower: { group: 'process', label: 'P', unit: 'kW', source: { circuit: 'hmu', message: 'P' }, verified: true },
  thermalPower: { group: 'process', label: 'T', unit: 'kW', source: { circuit: 'hmu', message: 'T' }, verified: true },
  flowSetpoint: { group: 'process', label: 'S', unit: '°C', source: { circuit: '700', message: 'S' }, verified: true },
  outdoorTemp: { group: 'process', label: 'O', unit: '°C', source: { circuit: 'hmu', message: 'O' }, verified: true },
  roomTemp: { group: 'process', label: 'R', unit: '°C', source: { circuit: '700', message: 'R' }, verified: true },
  heaterOn: { group: 'process', label: 'H', unit: '', source: { circuit: 'hmu', message: 'H' }, verified: true },
};

/** 7 Dec 2026, 00:10 in Italy (UTC+1). */
const START = Date.UTC(2026, 11, 6, 23, 10) / 1000;
const DAY = 86_400;
const MESSAGES: Record<Setting, string> = { curve: 'Hc1HeatCurve', setpoint: 'Z1DayTemp', roomSwitch: 'Hc1RoomTempSwitchOn' };

describe('ModulationTest', () => {
  const fake = new FakeEbusd();
  let url = '';
  let dir = '';
  let db: Db;
  let clock = START;
  let writes: string[] = [];
  let mails: { subject: string; text: string }[] = [];
  /** 'throw' = ebusctl error; 'ignored' = "done" but nothing changes; a setting name = only that one fails. */
  let failWrite: false | 'throw' | 'ignored' | Setting = false;

  // Writing updates the fake controller, like the real one.
  const writer: HeatingWriter = {
    async write(setting, value) {
      if (failWrite === 'throw' || failWrite === setting) throw new Error(`ebusctl "write -c 700 ${MESSAGES[setting]}": ERR: arbitration lost`);
      writes.push(`${setting}=${value}`);
      if (failWrite !== 'ignored') fake.set('700', MESSAGES[setting], { value });
    },
  };
  const notifier: Notifier = { send: async (subject, text) => void mails.push({ subject, text }) };
  const modulationTest = () => new ModulationTest({ db, ebusd: new EbusdClient(url, 500), writer, notifier, log: () => {}, clock: () => clock });
  const settings = (values: Record<Setting, SettingValue>) => {
    for (const s of Object.keys(values) as Setting[]) fake.set('700', MESSAGES[s], { value: values[s] });
  };
  /** Minute readings from `from` to `to`: compressor running 20 min every 2 hours, room 20.6 °C, unless overridden. */
  const readings = (from: number, to: number, over: { room?: number; setpoint?: number; outdoor?: number; heater?: number; cycleMin?: number; everyMin?: number } = {}) => {
    const insert = db.prepare(
      'INSERT OR REPLACE INTO process (ts, compressorModulation, electricPower, thermalPower, flowSetpoint, outdoorTemp, roomTemp, heaterOn) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (let t = from; t < to; t += 60) {
      const minute = Math.floor((t - from) / 60) % (over.everyMin ?? 120);
      const on = minute < (over.cycleMin ?? 20);
      insert.run(t, on ? 1 : 0, on ? 0.5 : 0, on ? 2.5 : 0, over.setpoint ?? 24, over.outdoor ?? 3, over.room ?? 20.6, over.heater ?? 0);
    }
  };
  const test = () => listEvents(db, 0, 2e9, ['modulation_test'])[0];
  const data = () => test()?.data as TestData;

  before(async () => {
    url = await fake.start();
  });
  after(() => fake.stop());
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'modulation-'));
    db = openDb(join(dir, 'test.db'));
    new Store(db, CATALOG, new TimeKeeper(() => true), { maxPendingSec: 60 });
    clock = START;
    writes = [];
    mails = [];
    failWrite = false;
    settings(BEFORE);
    fake.set('700', 'AdaptHeatCurve', { value: 'no' });
    fake.set('700', 'Z1OpMode', { value: 'day' });
    readings(START - 3600, START);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const started = async () => {
    assert.deepEqual(await modulationTest().tick(), { action: 'started', ok: true });
    writes = [];
    mails = [];
  };

  describe('start', () => {
    it('writes curve, setpoint and room activation at 00:10, in this order, and plans the end 4 days later', async () => {
      assert.deepEqual(await modulationTest().tick(), { action: 'started', ok: true });
      assert.deepEqual(writes, ['curve=0.1', 'setpoint=20', 'roomSwitch=modulating']);
      assert.equal(data().status, 'running');
      assert.deepEqual(data().written, ['curve', 'setpoint', 'roomSwitch']);
      assert.equal(data().endAt, START + 4 * DAY);
      assert.equal(test()?.tsEnd, null);
      assert.deepEqual(mails.map((m) => m.subject), ['prova della modulazione ambiente: avviata']);
      assert.match(mails[0]!.text, /curva da 0,20 a 0,10/);
      assert.match(mails[0]!.text, /venerdì 11 dicembre alle 00:10/);
    });

    it('waits for the night window, so that the first day is whole', async () => {
      for (const t of [START - 60, START + 6 * 3600 - 300 + 300]) {
        clock = t;
        readings(t - 120, t);
        assert.deepEqual(await modulationTest().tick(), { action: 'idle', reason: 'outside the start window' });
      }
      assert.deepEqual(writes, []);
    });

    const refused: [string, () => void, RegExp][] = [
      ['the curve is not 0.20', () => settings({ ...BEFORE, curve: 0.227518 }), /Hc1HeatCurve is 0.227518/],
      ['room activation is already on', () => settings({ ...BEFORE, roomSwitch: 'modulating' }), /Hc1RoomTempSwitchOn is modulating/],
      ['curve adaptation is on', () => fake.set('700', 'AdaptHeatCurve', { value: 'yes' }), /AdaptHeatCurve is yes/],
      ['ZONE 1 is not on day', () => fake.set('700', 'Z1OpMode', { value: 'auto' }), /Z1OpMode is auto/],
      ['a setting cannot be read', () => fake.remove('700', 'Z1DayTemp'), /Z1DayTemp is null/],
      ['the latest reading is old', () => db.prepare('DELETE FROM process WHERE ts > ?').run(START - 600), /no recent reading/],
    ];
    for (const [when, arrange, reason] of refused) {
      it(`does not start when ${when}`, async () => {
        arrange();
        const result = await modulationTest().tick();
        assert.equal(result.action, 'idle');
        assert.match((result as { reason: string }).reason, reason);
        assert.deepEqual(writes, []);
        assert.equal(test(), undefined);
      });
    }

    it('undoes what it wrote when a write fails, and does not try again', async () => {
      failWrite = 'roomSwitch';
      const result = await modulationTest().tick();
      assert.equal(result.action, 'started');
      assert.equal((result as { ok: boolean }).ok, false);
      assert.deepEqual(writes, ['curve=0.1', 'setpoint=20', 'setpoint=17.5', 'curve=0.2']);
      assert.equal(data().status, 'done');
      assert.equal(data().outcome, 'start_failed');
      assert.deepEqual(mails.map((m) => m.subject), ['prova della modulazione ambiente: non partita']);
      clock += DAY;
      readings(clock - 120, clock);
      assert.deepEqual(await modulationTest().tick(), { action: 'idle', reason: 'finished' });
    });

    it('undoes a start interrupted by a restart of the app', async () => {
      const interrupted: HeatingWriter = {
        async write(setting, value) {
          writes.push(`${setting}=${value}`);
          fake.set('700', MESSAGES[setting], { value });
          if (setting === 'setpoint') throw new Error('process stopped');
        },
      };
      // The write lands but the app "dies": simulate by leaving the event in "starting".
      await new ModulationTest({ db, ebusd: new EbusdClient(url, 500), writer: interrupted, notifier, log: () => {}, clock: () => clock }).tick();
      db.prepare(`UPDATE events SET data = json_set(data, '$.status', 'starting', '$.outcome', NULL, '$.reason', NULL) WHERE kind = 'modulation_test'`).run();
      settings(DURING);
      writes = [];
      const result = await modulationTest().tick();
      assert.equal(result.action, 'restored');
      assert.deepEqual(writes, ['roomSwitch=off', 'setpoint=17.5', 'curve=0.2']);
    });
  });

  describe('while running', () => {
    beforeEach(started);

    it('keeps going while everything is within the limits', async () => {
      clock = START + 8 * 3600;
      readings(START, clock);
      assert.deepEqual(await modulationTest().tick(), { action: 'running' });
      assert.deepEqual(writes, []);
    });

    it('stops without writing when a setting is changed on the display', async () => {
      clock = START + 3600;
      readings(START, clock);
      fake.set('700', 'Z1DayTemp', { value: 21 });
      assert.deepEqual(await modulationTest().tick(), { action: 'stopping', outcome: 'display' });
      assert.deepEqual(writes, []);
      assert.equal(data().status, 'done');
      assert.equal(test()?.tsEnd, clock);
      assert.deepEqual(mails.map((m) => m.subject), ['prova della modulazione ambiente: fermata, impostazioni cambiate dal display']);
      assert.match(mails[0]!.text, /temperatura giorno della ZONE 1: 21,0 °C/);
    });

    it('does not take an unreadable setting for a change', async () => {
      clock = START + 3600;
      readings(START, clock);
      fake.remove('700', 'Hc1HeatCurve');
      assert.deepEqual(await modulationTest().tick(), { action: 'running' });
    });

    const limits: [string, Parameters<typeof readings>[2], number, RegExp][] = [
      ['the room sensor stays below 20.0 °C for 6 hours', { room: 19.9 }, 6 * 3600, /in media a 19,90 °C nelle ultime 6 ore/],
      ['the room sensor averages 22.0 °C over 6 hours', { room: 22.0 }, 6 * 3600, /in media a 22,00 °C nelle ultime 6 ore \(limite 22,0\)/],
      ['the cycles get shorter than 15 minutes', { cycleMin: 10, everyMin: 60 }, 3 * 3600, /3 cicli sotto i 15 minuti/],
      ['the compressor starts more than 15 times a day', { cycleMin: 20, everyMin: 45 }, 12 * 3600, /16 avvii del compressore/],
      ['the request stays above 27 °C with more than 0 °C outside', { setpoint: 27.5, outdoor: 2 }, 2 * 3600, /mandata richiesta a 27,5 °C/],
      ['the backup heater comes on', { heater: 1 }, 600, /resistenza elettrica accesa/],
    ];
    for (const [when, over, after, reason] of limits) {
      it(`puts the previous settings back when ${when}`, async () => {
        clock = START + after;
        readings(START, clock, over);
        const result = await modulationTest().tick();
        assert.equal(result.action, 'restored');
        assert.deepEqual(writes, ['roomSwitch=off', 'setpoint=17.5', 'curve=0.2']);
        assert.equal(data().outcome, 'stopped');
        assert.match(String(data().reason), reason);
        assert.equal(test()?.tsEnd, clock);
        assert.deepEqual(mails.map((m) => m.subject), ['prova della modulazione ambiente: interrotta']);
        assert.match(mails[0]!.text, /ho rimesso le impostazioni di prima/);
      });
    }

    it('keeps going with the sensor at 21.8 °C, as with the pellet stove on', async () => {
      clock = START + 8 * 3600;
      readings(START, clock, { room: 21.8 });
      assert.deepEqual(await modulationTest().tick(), { action: 'running' });
    });

    it('does not judge the room sensor in the first 6 hours', async () => {
      clock = START + 5 * 3600;
      readings(START, clock, { room: 19.5 });
      assert.deepEqual(await modulationTest().tick(), { action: 'running' });
    });

    it('does not stop for a high request when it is freezing outside', async () => {
      clock = START + 3 * 3600;
      readings(START, clock, { setpoint: 27.5, outdoor: -3 });
      assert.deepEqual(await modulationTest().tick(), { action: 'running' });
    });
  });

  describe('test started with the day temperature at 20.5 (7 Dec 2026)', () => {
    beforeEach(async () => {
      await started();
      fake.set('700', 'Z1DayTemp', { value: 20.5 }); // what the first version of the test wrote
    });

    it('moves it to 20.0 with one write and an email, then keeps going', async () => {
      clock = START + 11 * 3600;
      readings(START, clock);
      assert.deepEqual(await modulationTest().tick(), { action: 'adjusted', ok: true });
      assert.deepEqual(writes, ['setpoint=20']);
      assert.equal(data().adjustedAt, clock);
      assert.deepEqual(mails.map((m) => m.subject), ['prova della modulazione ambiente: temperatura giorno a 20,0 °C']);
      clock += 300;
      readings(clock - 300, clock);
      assert.deepEqual(await modulationTest().tick(), { action: 'running' });
      assert.deepEqual(writes, ['setpoint=20']);
    });

    it('stops the test after 3 writes that do not take', async () => {
      failWrite = 'ignored';
      for (let i = 1; i <= 3; i++) {
        clock = START + 11 * 3600 + i * 300;
        readings(clock - 300, clock);
        assert.deepEqual(await modulationTest().tick(), { action: 'adjusted', ok: false, error: 'riletto 20,5 °C dopo la scrittura' });
      }
      failWrite = false;
      clock += 300;
      readings(clock - 300, clock);
      assert.equal((await modulationTest().tick()).action, 'restored');
      assert.equal(data().outcome, 'stopped');
      assert.match(String(data().reason), /ancora a 20,5 °C dopo 3 scritture di 20,0 °C/);
      assert.deepEqual(writes.slice(-3), ['roomSwitch=off', 'setpoint=17.5', 'curve=0.2']);
    });

    it('puts back 17.5 from 20.5 too at the end', async () => {
      clock = START + 4 * DAY;
      readings(clock - 3600, clock);
      assert.deepEqual(await modulationTest().tick(), { action: 'restored', outcome: 'completed' });
      assert.deepEqual(writes, ['roomSwitch=off', 'setpoint=17.5', 'curve=0.2']);
      assert.equal(data().found, undefined);
    });

    it('describes the day of the change with both setpoints', async () => {
      clock = START + 11 * 3600;
      readings(START - DAY, START + DAY, { room: 20.7, setpoint: 23.4, outdoor: 3 });
      await modulationTest().tick();
      mails = [];
      clock = START + DAY + 8 * 3600;
      await modulationTest().morning();
      assert.match(mails[0]!.text, /setpoint 20,5 °C fino alle 11:10, poi 20,0 °C/);
    });
  });

  describe('end of the test', () => {
    beforeEach(started);

    it('puts the previous settings back at 00:10 after 4 days, in reverse order, without an email', async () => {
      clock = START + 4 * DAY;
      readings(clock - 3600, clock);
      assert.deepEqual(await modulationTest().tick(), { action: 'restored', outcome: 'completed' });
      assert.deepEqual(writes, ['roomSwitch=off', 'setpoint=17.5', 'curve=0.2']);
      assert.equal(data().status, 'done');
      assert.equal(test()?.tsEnd, clock);
      assert.deepEqual(mails, []);
      clock += 300;
      assert.deepEqual(await modulationTest().tick(), { action: 'idle', reason: 'finished' });
    });

    it('never rewrites a value already back, and leaves alone one changed on the display', async () => {
      fake.set('700', 'Z1DayTemp', { value: 17.5 }); // put back by hand between two ticks
      fake.set('700', 'Hc1HeatCurve', { value: 0.25 }); // changed by hand
      clock = START + 4 * DAY;
      readings(clock - 3600, clock);
      assert.deepEqual(await modulationTest().tick(), { action: 'restored', outcome: 'completed' });
      assert.deepEqual(writes, ['roomSwitch=off']);
      assert.deepEqual(data().found, { curve: 0.25 });
      assert.deepEqual(mails.map((m) => m.subject), ['impostazioni della VRC 700 di nuovo a posto']);
      assert.match(mails[0]!.text, /tranne:\n- curva l'ho trovata a 0,25 e non l'ho toccata/);
    });

    it('retries a failed restore, emails after 15 minutes, and again when it is back', async () => {
      failWrite = 'throw';
      clock = START + 4 * DAY;
      readings(clock - 3600, clock);
      assert.equal((await modulationTest().tick()).action, 'stopping');
      assert.equal(mails.length, 0);
      clock += RESTORE_ALERT_SEC;
      assert.equal((await modulationTest().tick()).action, 'restore_failed');
      assert.deepEqual(mails.map((m) => m.subject), ['URGENTE: la VRC 700 è ancora con le impostazioni della prova']);
      failWrite = false;
      clock += 300;
      assert.deepEqual(await modulationTest().tick(), { action: 'restored', outcome: 'completed' });
      assert.deepEqual(mails.map((m) => m.subject).at(-1), 'impostazioni della VRC 700 di nuovo a posto');
    });

    it(`stops writing after ${MAX_RESTORE_WRITES} restore writes`, async () => {
      failWrite = 'ignored';
      clock = START + 4 * DAY;
      for (let i = 0; i < 10; i++) {
        clock += 300;
        await modulationTest().tick();
      }
      assert.equal(writes.length, MAX_RESTORE_WRITES);
      assert.equal(data().status, 'restoring');
    });
  });

  describe('morning email', () => {
    beforeEach(started);

    it('compares each test day, once, and closes with the summary after the restore', async () => {
      readings(START - 7 * DAY, START + 4 * DAY);
      for (let day = 1; day <= 4; day++) {
        clock = START + day * DAY - 600 + 8 * 3600 + 300; // 08:05 of the next day
        if (day === 4) {
          const end = START + 4 * DAY;
          const now = clock;
          clock = end;
          await modulationTest().tick();
          clock = now;
        }
        assert.deepEqual(await modulationTest().morning(), { sent: true });
        assert.deepEqual(await modulationTest().morning(), { sent: false, reason: 'already sent' });
      }
      assert.deepEqual(mails.map((m) => m.subject), [
        'prova della modulazione ambiente: giorno 1 di 4',
        'prova della modulazione ambiente: giorno 2 di 4',
        'prova della modulazione ambiente: giorno 3 di 4',
        'prova della modulazione ambiente: giorno 4 di 4, prova finita',
      ]);
      assert.match(mails[0]!.text, /^lunedì 7 dicembre: esterna media 3,0 °C\./);
      assert.match(mails[0]!.text, /La prova continua/);
      assert.match(mails[3]!.text, /Totale dei 4 giorni/);
      assert.match(mails[3]!.text, /La prova è finita/);
      clock += DAY;
      assert.deepEqual(await modulationTest().morning(), { sent: false, reason: 'yesterday was not a test day' });
    });

    it('measures how much the modulation takes off the curve', async () => {
      // Curve alone with 20.0 / 0.10 at 3 °C: 23.86 °C; the controller asks 23.4 with the room 0.7 °C above.
      readings(START, START + DAY, { room: 20.7, setpoint: 23.4, outdoor: 3 });
      clock = START + DAY + 8 * 3600;
      await modulationTest().morning();
      assert.match(mails[0]!.text, /la curva da sola chiederebbe 23,9 °C, quindi la modulazione ha tolto in media 0,5 °C/);
      assert.match(mails[0]!.text, /setpoint 20,0 °C, scarto medio \+0,70 °C/);
      assert.match(mails[0]!.text, /−0,6 °C di mandata per ogni grado/);
    });
  });
});

describe('endOf', () => {
  it('is 00:10 local of the fifth day, also across a clock change', () => {
    assert.equal(endOf('2026-12-07'), Date.UTC(2026, 11, 10, 23, 10) / 1000);
    // 25 Oct 2026: back to UTC+1 on the 25th; the end on the 27th is at 00:10 UTC+1.
    assert.equal(endOf('2026-10-23'), Date.UTC(2026, 9, 26, 23, 10) / 1000);
  });
});

describe('EbusctlHeatingWriter', () => {
  it('sends exactly the six allowed writes, and nothing else', async () => {
    const received: string[] = [];
    const server = createServer((socket) => {
      socket.on('data', (chunk) => {
        received.push(chunk.toString());
        socket.write('done\n\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const writer = new EbusctlHeatingWriter('127.0.0.1', (server.address() as AddressInfo).port, 2000);
      for (const s of ['curve', 'setpoint', 'roomSwitch'] as const) {
        await writer.write(s, DURING[s]);
        await writer.write(s, BEFORE[s]);
      }
      await assert.rejects(writer.write('curve', 0.4), /refused/);
      await assert.rejects(writer.write('setpoint', 21), /refused/);
      await assert.rejects(writer.write('setpoint', 20.5), /refused/);
      await assert.rejects(writer.write('roomSwitch', 'thermostat'), /refused/);
      await assert.rejects(writer.write('opMode' as Setting, 'off'), /refused/);
      assert.deepEqual(received, [
        'write -c 700 Hc1HeatCurve 0.1\n',
        'write -c 700 Hc1HeatCurve 0.2\n',
        'write -c 700 Z1DayTemp 20\n',
        'write -c 700 Z1DayTemp 17.5\n',
        'write -c 700 Hc1RoomTempSwitchOn modulating\n',
        'write -c 700 Hc1RoomTempSwitchOn off\n',
      ]);
    } finally {
      server.close();
    }
  });
});
