import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { AlarmControl, areasPayload, gatePayload, parseAreasCommand, parseGateCommand, type AreasCommand } from '../../src/control/alarm.ts';
import { silentLogger } from '../../src/log.ts';
import { HomeAlarm } from '../../src/pyronix/alarm.ts';
import { FakePyronix } from '../support/fake-pyronix.ts';

const set = (areas: number[], force = false): AreasCommand => ({ action: 'set', areas, force });
/** The first byte of a login, a comma. */
const LOGIN = 0x2c;
const unset = (areas: number[]): AreasCommand => ({ action: 'unset', areas, force: false });

describe('alarm commands: what is asked and what is sent', () => {
  it('takes one or more areas to set or unset, and nothing else', () => {
    assert.deepEqual(parseAreasCommand({ action: 'set', areas: [2, 0] }), set([2, 0]));
    assert.deepEqual(parseAreasCommand({ action: 'set', areas: [0], force: true }), set([0], true));
    assert.deepEqual(parseAreasCommand({ action: 'unset', areas: [7] }), unset([7]));
    const wrong = [null, 'set', {}, { action: 'open', areas: [0] }, { action: 'set' }, { action: 'set', areas: [] }, { action: 'set', areas: [0, 0] }, { action: 'set', areas: ['0'] }, { action: 'set', areas: [256] }, { action: 'set', areas: [-1] }, { action: 'set', areas: [0.5] }, { action: 'set', areas: [0], force: 1 }, { action: 'unset', areas: [0], force: true }];
    for (const body of wrong) assert.equal(parseAreasCommand(body), null, JSON.stringify(body));
  });

  it("writes them as the phone's app does", () => {
    assert.equal(areasPayload(set([3, 0])).toString('hex'), '2d020003');
    assert.equal(areasPayload(set([0], true)).toString('hex'), '2d8100');
    assert.equal(areasPayload(unset([0, 7])).toString('hex'), '2f020007');
    assert.equal(gatePayload(0).toString('hex'), '310001');
  });
});

const BOTH = { areas: true, gate: 0 };

describe('alarm commands: on a panel', () => {
  let fake: FakePyronix;
  let url: string;
  let alarm: HomeAlarm;
  let control: AlarmControl;
  /** What was sent besides the login. */
  const commands = (): string[] => fake.sent.slice(1).map((b) => b.toString('hex'));
  const states = (): (string | null)[] => alarm.look().panel!.areas.map((a) => a.state);
  async function until(check: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 400; i++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`never: ${what}`);
  }

  beforeEach(async () => {
    fake = new FakePyronix();
    fake.mayUnset.push(1);
    url = await fake.start();
    alarm = new HomeAlarm({ systemId: fake.systemId, appPassword: fake.appPassword, userCode: fake.userCode, deviceName: 'Casa', url }, silentLogger, { retrySec: 0.02 });
    control = new AlarmControl(alarm, BOTH, silentLogger, 0.3);
    alarm.connect();
    await until(() => alarm.look().connection === 'live', 'live');
  });
  afterEach(async () => {
    alarm.close();
    await fake.stop();
  });

  it('sets an area, which counts down first, and unsets it', async () => {
    assert.equal(await control.run(set([0])), 'done');
    assert.equal(states()[0], 'setting');
    await until(() => states()[0] === 'set', 'set');
    assert.equal(await control.run(unset([0])), 'done');
    assert.equal(states()[0], 'unset');
    assert.deepEqual(commands(), ['2d0100', '2f0100']);
  });

  it('takes several areas together, and sends only those that change', async () => {
    assert.equal(await control.run(unset([0, 1])), 'done');
    assert.equal(await control.run(set([1, 0])), 'done');
    assert.equal(await control.run(set([1, 0])), 'already');
    assert.equal(await control.run(unset([1, 0])), 'done');
    assert.deepEqual(commands(), ['2f0101', '2d020001', '2f020001']);
  });

  it('with a window open sends nothing, unless told to leave it out', async () => {
    fake.move(1, 1);
    await until(() => states()[0] === 'notReady', 'not ready');
    assert.equal(await control.run(set([0])), 'notReady');
    assert.deepEqual(commands(), []);
    assert.equal(await control.run(set([0], true)), 'done');
    assert.deepEqual(commands(), ['2d8100']);
    await until(() => alarm.look().panel!.inputs[1]!.omitted, 'the window left out');
    // Unset with the window still open: the area says "not ready", which is unset all the same.
    assert.equal(await control.run(unset([0])), 'done');
    assert.equal(states()[0], 'notReady');
  });

  it('says when the panel refuses, also the second time', async () => {
    fake.trick = 'cancel';
    assert.equal(await control.run(set([0])), 'refused');
    assert.equal(await control.run(set([0])), 'done', 'the old refusal is not an answer to the new command');
  });

  it('does not set an area in alarm, nor one that the panel says cannot be set', async () => {
    fake.areas[0]!.V = 2;
    alarm.close();
    await until(() => !fake.connected, 'closed');
    alarm.connect();
    await until(() => states()[0] === 'alarm' && alarm.look().connection === 'live', 'in alarm');
    assert.equal(await control.run(set([0])), 'blocked');
    assert.equal(await control.run(unset([0])), 'done', 'unset stops it');
    assert.deepEqual(fake.sent.filter((b) => b[0] === 0x2d), []);
  });

  it('never repeats a command that had no answer, not even on a new connection', async () => {
    fake.trick = 'silent';
    assert.equal(await control.run(set([0])), 'unconfirmed');
    fake.trick = 'drop';
    assert.equal(await control.run(unset([1])), 'unconfirmed');
    assert.equal(await control.run(unset([1])), 'notConnected');
    await until(() => alarm.look().connection === 'live', 'live again');
    assert.deepEqual(fake.sent.filter((b) => b[0] !== LOGIN).map((b) => b.toString('hex')), ['2d0100', '2f0101']);
  });

  it('takes one command at a time', async () => {
    fake.trick = 'silent';
    const first = control.run(set([0]));
    assert.equal(await control.run(unset([1])), 'busy');
    await first;
    assert.deepEqual(commands(), ['2d0100']);
  });

  it('sends nothing without a connection, and keeps the one it has until the answer', async () => {
    alarm.close();
    await until(() => !fake.connected, 'closed');
    assert.equal(await control.run(set([0])), 'notConnected');
    const brief = new HomeAlarm({ systemId: fake.systemId, appPassword: fake.appPassword, userCode: fake.userCode, deviceName: 'Casa', url }, silentLogger, { lookSec: 1 });
    brief.connect();
    await until(() => brief.look().connection === 'live', 'live');
    fake.trick = 'silent';
    // Nobody looks any more: the page was closed right after the press.
    const sent = new AlarmControl(brief, BOTH, silentLogger, 2.5).run(set([0]));
    await new Promise((resolve) => setTimeout(resolve, 2300));
    assert.ok(fake.connected);
    assert.equal(await sent, 'unconfirmed');
    await until(() => !fake.connected, 'then it lets go');
  });

  it("presses the gate's button once for a double tap, and again to stop it", async () => {
    assert.equal(control.pressGate(0), 'sent');
    assert.equal(control.pressGate(0), 'tooSoon');
    await until(() => control.pressGate(0) === 'sent', 'pressed again');
    await until(() => commands().length === 2, 'both arrived');
    assert.deepEqual(commands(), ['310001', '310001']);
  });

  it('does not make the gate wait for the answer to another command', async () => {
    fake.trick = 'silent';
    const areas = control.run(set([0]));
    assert.equal(control.pressGate(0), 'sent');
    assert.equal(await areas, 'unconfirmed');
    assert.deepEqual(commands(), ['2d0100', '310001']);
  });

  it('operates no output but the gate, and only if it goes off by itself', async () => {
    assert.equal(control.pressGate(1), 'notAGate');
    assert.equal(new AlarmControl(alarm, { areas: true, gate: null }, silentLogger).pressGate(0), 'notAGate');
    await assert.rejects(new AlarmControl(alarm, { areas: false, gate: 0 }, silentLogger).run(set([0])), /are off/);
    fake.outputs[0]!.P = 0;
    alarm.close();
    await until(() => !fake.connected, 'closed');
    assert.equal(control.pressGate(0), 'notConnected');
    alarm.connect();
    await until(() => alarm.look().connection === 'live', 'live');
    assert.equal(control.pressGate(0), 'notAGate', 'one that stays on');
    assert.deepEqual(fake.sent.filter((b) => b[0] !== LOGIN), []);
    for (const body of [null, {}, { output: '0' }, { output: null }]) assert.equal(parseGateCommand(body), null);
  });

  it('sends nothing on a connection that has gone silent: it could arrive much later', () => {
    mock.timers.enable({ apis: ['Date'], now: Date.now() + 76_000 });
    try {
      assert.equal(control.pressGate(0), 'notConnected');
      assert.equal(alarm.look().connection, 'off');
      assert.deepEqual(commands(), []);
    } finally {
      mock.timers.reset();
    }
  });
});
