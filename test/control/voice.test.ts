import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { AlarmControl } from '../../src/control/alarm.ts';
import { VoiceControl, type VoicePowers } from '../../src/control/voice.ts';
import { silentLogger } from '../../src/log.ts';
import { HomeAlarm } from '../../src/pyronix/alarm.ts';
import { openDb } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import { createWebServer } from '../../src/web/server.ts';
import { FakePyronix } from '../support/fake-pyronix.ts';

describe('voice commands', () => {
  let fake: FakePyronix;
  let alarm: HomeAlarm;
  let control: AlarmControl;
  let mails: string[];
  const make = (powers: VoicePowers = { gate: true, area: 0 }, times = {}): VoiceControl =>
    new VoiceControl({ alarm, control, powers, notifier: { send: async (subject, text) => void mails.push(`${subject}: ${text}`) }, log: silentLogger, times: { pollMs: 5, connectMs: { gate: 2000, area: 2000 }, exitMs: 1000, ...times } });
  /** What was sent besides the logins. */
  const commands = (): string[] => fake.sent.filter((b) => b[0] !== 0x2c).map((b) => b.toString('hex'));
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  beforeEach(async () => {
    fake = new FakePyronix();
    fake.mayUnset.push(1);
    alarm = new HomeAlarm({ systemId: fake.systemId, appPassword: fake.appPassword, userCode: fake.userCode, deviceName: 'Casa', url: await fake.start() }, silentLogger, { retrySec: 0.02 });
    control = new AlarmControl(alarm, { areas: true, gate: 0 }, silentLogger, 0.3);
    mails = [];
  });
  afterEach(async () => {
    alarm.close();
    await fake.stop();
  });

  it('connects by itself, and sets and unsets its one area', async () => {
    const voice = make();
    assert.equal(alarm.look().connection, 'off');
    assert.equal(await voice.run('set'), 'done');
    assert.equal(alarm.look().panel!.areas[0]!.state, 'set', 'not while it counts down');
    assert.equal(await voice.run('set'), 'done', 'already set');
    assert.equal(await voice.run('unset'), 'done');
    assert.deepEqual(commands(), ['2d0100', '2f0100']);
    assert.deepEqual(mails, []);
  });

  it('leaves the other areas alone: one that is set stays so', async () => {
    assert.equal(await make().run('unset'), 'done');
    assert.equal(alarm.look().panel!.areas[1]!.state, 'set');
    assert.deepEqual(commands(), []);
  });

  it('never sets with something open, and says so without naming it', async () => {
    fake.move(1, 1);
    assert.equal(await make().run('set'), 'open');
    assert.deepEqual([commands(), mails.length], [[], 1]);
    assert.ok(/aperto/.test(mails[0]!) && !/Finestra|Studio/.test(mails[0]!), mails[0]);
  });

  it('calls it set only when the panel says that it is', async () => {
    fake.trick = 'cancel';
    assert.equal(await make().run('set'), 'failed');
    fake.exitMs = 60_000;
    assert.equal(await make({ gate: true, area: 0 }, { exitMs: 100 }).run('set'), 'failed', 'still counting down when it should have ended');
    assert.equal(mails.length, 2);
  });

  it('presses the gate once, however many times it is said', async () => {
    const voice = make();
    assert.deepEqual(await Promise.all([voice.run('gate'), voice.run('gate')]), ['done', 'repeated']);
    assert.equal(await voice.run('gate'), 'repeated', 'it is moving: a press would stop it');
    await wait(50);
    assert.deepEqual(commands(), ['310001']);
    assert.equal(control.pressGate(0), 'tooSoon', "the buttons' own pause, not this one");
    await wait(510);
    assert.equal(control.pressGate(0), 'sent', 'the buttons still stop it');
    const quick = make({ gate: true, area: 0 }, { gateMs: 0 });
    await wait(510);
    assert.equal(await quick.run('gate'), 'done');
    await wait(50);
    assert.equal(commands().length, 3);
  });

  it('obeys the last of two opposite commands', async () => {
    const voice = make();
    assert.deepEqual(await Promise.all([voice.run('set'), voice.run('unset')]), ['repeated', 'done']);
    assert.deepEqual(commands(), []);
  });

  it('waits for a second try for an area, and not for the gate', async () => {
    fake.refusals.push('n', 'n', 'n');
    const voice = make({ gate: true, area: 0 }, { connectMs: { gate: 30, area: 2000 } });
    assert.deepEqual(await Promise.all([voice.run('gate'), voice.run('set')]), ['unreachable', 'done']);
    assert.deepEqual(commands(), ['2d0100']);
  });

  it('drops a command that cannot leave in time', async () => {
    fake.refusals.push(...'nnnnnnnnnn');
    const voice = make({ gate: true, area: 0 }, { connectMs: { gate: 60, area: 60 } });
    assert.deepEqual(await Promise.all([voice.run('gate'), voice.run('set')]), ['unreachable', 'unreachable']);
    fake.refusals.length = 0;
    alarm.connect();
    for (let i = 0; i < 200 && alarm.look().connection !== 'live'; i++) await wait(10);
    await wait(100);
    assert.deepEqual([alarm.look().connection, commands(), mails.length], ['live', [], 2]);
  });

  it('answers only the bridge, and only for what is on', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pdc-voice-'));
    const db = openDb(join(dir, 'v.db'));
    const tk = new TimeKeeper(() => true);
    const token = 'v'.repeat(40);
    const serve = async (voice?: { token: string; control: VoiceControl }): Promise<{ server: Server; url: string }> => {
      const server = createWebServer({ db, store: new Store(db, {}, tk, { maxPendingSec: 3600 }), acquisition: { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition, catalog: {}, timeKeeper: tk, staticDir: dir, log: silentLogger, access: { verify: async () => 'me@example.org' }, alarm, alarmControl: control, ...(voice ? { voice } : {}) });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/voice` };
    };
    const on = await serve({ token, control: make({ gate: true, area: null }) });
    const off = await serve();
    const json = { 'content-type': 'application/json' };
    const post = (url: string, headers: Record<string, string>, body: object) => fetch(url, { method: 'POST', headers: { ...json, ...headers }, body: JSON.stringify(body) });
    try {
      const auth = { authorization: `Bearer ${token}` };
      assert.deepEqual(await (await fetch(on.url, { headers: auth })).json(), { gate: true, area: null });
      const strangers = [{}, { authorization: 'Bearer wrong' }, { ...auth, 'cf-connecting-ip': '203.0.113.7', 'cf-access-jwt-assertion': 'me' }] as Record<string, string>[];
      for (const who of strangers) assert.deepEqual([(await fetch(on.url, { headers: who })).status, (await post(on.url, who, { command: 'gate' })).status], [404, 404], JSON.stringify(who));
      assert.equal((await post(off.url, auth, { command: 'gate' })).status, 404);
      assert.deepEqual([(await post(on.url, auth, { command: 'set' })).status, (await post(on.url, auth, { command: 'open' })).status], [404, 400]);
      assert.equal(fake.sessions, 0);
      assert.deepEqual(await (await post(on.url, auth, { command: 'gate' })).json(), { result: 'done' });
      await wait(50);
      assert.deepEqual(commands(), ['310001']);
    } finally {
      for (const { server } of [on, off]) {
        server.closeAllConnections();
        server.close();
      }
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
