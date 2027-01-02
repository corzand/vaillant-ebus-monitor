import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { silentLogger } from '../../src/log.ts';
import { HomeAlarm, type AlarmTimes, type AlarmView } from '../../src/pyronix/alarm.ts';
import { PanelRecords } from '../../src/pyronix/documents.ts';
import { cloudMessage, fixedKey, FrameBuffer, FrameCodec, PyronixError, type PyronixConfig } from '../../src/pyronix/protocol.ts';
import { FakePyronix } from '../support/fake-pyronix.ts';

const CONFIG: PyronixConfig = { systemId: 'ABCD2345', appPassword: 'pw', userCode: '4826', deviceName: 'Casa', url: 'ws://127.0.0.1:1' };

describe('pyronix: protocol', () => {
  it('derives the key of the app password and the system ID', () => {
    // The same value as in the tests of https://github.com/fregster/ha-pyronix-integration, written apart from this code.
    assert.equal(fixedKey('secretpw', '12345678').toString('hex'), '27e9258d63d88ab4b0d597e522fa03de');
  });

  it('cuts messages out of a stream that does not keep them together', () => {
    const buffer = new FrameBuffer();
    assert.deepEqual(buffer.feed(' <e>w x</e>(QU'), ['<e>w x</e>']);
    assert.deepEqual(buffer.feed('I=)(Qg==)<'), ['(QUI=)', '(Qg==)']);
    assert.deepEqual(buffer.feed('e>u</e>'), ['<e>u</e>']);
    assert.throws(() => buffer.feed('hello'), PyronixError);
  });

  it('sends the app password only to connect, and the same device each time', () => {
    const plain = (kind: 'subscription' | 'password' | 'connect') => Buffer.from(cloudMessage(CONFIG, kind).slice(1, -1), 'base64').toString();
    assert.ok(!plain('subscription').includes('<z>') && !plain('password').includes('<z>'));
    assert.match(plain('connect'), /^<p><n>Casa<\/n><u>none<\/u><a>ABCD2345<\/a><b>Casa<\/b><z>pw<\/z><i>[0-9a-f]{16}<\/i>/);
    assert.equal(plain('connect'), cloudMessage(CONFIG, 'connect', true).slice(1, -1));
  });

  it('refuses a frame that was changed, repeated or cut', () => {
    const [app, panel] = [new FrameCodec(), new FrameCodec()];
    app.key = panel.key = Buffer.alloc(16, 7);
    const first = app.frame('D', Buffer.from('ciao'));
    assert.equal(panel.open(first).body.toString(), 'ciao');
    assert.throws(() => panel.open(first), /out of order/);
    const raw = Buffer.from(app.frame('D', Buffer.from('ciao')).slice(1, -1), 'base64');
    raw[6]! ^= 1;
    assert.throws(() => panel.open(`(${raw.toString('base64')})`), /does not check/);
    assert.throws(() => panel.open(`(${raw.subarray(0, 20).toString('base64')})`), /broken/);
  });
});

describe('pyronix: documents', () => {
  it('shows an area in use also when it cannot be set, and hides the ones not in use', () => {
    const records = new PanelRecords();
    records.take({ type: 'area', SetType: 'Level', Detail: [{ R: 0, C: 'A', N: ' ', V: 4 }, { R: 3, C: 'D', N: 'Area D', V: 4 }, { R: 'x' }, null] });
    records.take({ type: 'input', Detail: [{ R: 5, N: 'Porta', L: 'Sala', V: 9, B: 1, A: { R: [0] } }] });
    assert.equal(records.complete, false);
    records.take({ type: 'user', SetAreas: { R: [0] } });
    records.take('nonsense');
    assert.equal(records.complete, true);
    const view = records.view();
    assert.deepEqual(view.areas, [{ id: 0, name: 'Area A', state: 'blocked', faults: [], canSet: true, canUnset: false }]);
    assert.deepEqual(view.inputs, [{ id: 5, name: 'Porta, Sala', state: null, omitted: true, areas: [0] }]);
    assert.equal(view.levels, true);
  });
});

describe('pyronix: the alarm', () => {
  let fake: FakePyronix;
  let url: string;
  let alarm: HomeAlarm | null;
  const make = (times: Partial<AlarmTimes> = {}, config: Partial<PyronixConfig> = {}): HomeAlarm =>
    (alarm = new HomeAlarm({ systemId: fake.systemId, appPassword: fake.appPassword, userCode: fake.userCode, deviceName: 'Casa', url, ...config }, silentLogger, { retrySec: 0.02, ...times }));
  async function until(check: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 400; i++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`never: ${what}`);
  }
  const seen = async (a: HomeAlarm, check: (v: AlarmView) => boolean, what: string): Promise<AlarmView> => {
    await until(() => check(a.look()), what);
    return a.look();
  };

  beforeEach(async () => {
    fake = new FakePyronix();
    url = await fake.start();
    alarm = null;
  });
  afterEach(async () => {
    alarm?.close();
    await fake.stop();
  });

  it('connects only when asked, and reads areas, inputs, outputs and faults', async () => {
    fake.faults.push('Mains fail ');
    const a = make();
    assert.deepEqual(a.look(), { connection: 'off', failure: null, panel: null, readTs: null });
    assert.equal(fake.sessions, 0);
    assert.equal(a.connect().connection, 'connecting');
    const { panel } = await seen(a, (v) => v.connection === 'live', 'live');
    assert.equal(panel!.firmware, '10.25');
    assert.deepEqual(panel!.areas.map((x) => [x.name, x.state, x.canSet, x.canUnset]), [['Casa', 'unset', true, true], ['Garage', 'set', true, false]]);
    assert.deepEqual(panel!.inputs.map((i) => i.name), ['Porta ingresso', 'Finestra, Studio', 'Basculante']);
    assert.deepEqual(panel!.outputs, [{ id: 0, name: 'Cancello', pulseSec: 3 }]);
    assert.deepEqual(panel!.inputs.map((i) => i.omitted), [false, false, true]);
    assert.deepEqual(panel!.faults, ['Mains fail']);
  });

  it('follows a window that opens, answers heartbeats and sends the panel nothing else', async () => {
    const a = make();
    a.connect();
    await seen(a, (v) => v.connection === 'live', 'live');
    fake.move(1, 1);
    const { panel } = await seen(a, (v) => v.panel!.inputs[1]!.state === 'open', 'open');
    assert.deepEqual([panel!.areas[0]!.state, panel!.areas[0]!.faults], ['notReady', ['Finestra Open']]);
    fake.heartbeat();
    await until(() => fake.sent.length === 2, 'the heartbeat');
    a.close();
    await until(() => fake.goodbyes === 1 && !fake.connected, 'the goodbye');
    assert.deepEqual(fake.sent.map((b) => b.toString()), [',4826\n', ' ']);
    assert.equal(a.look().connection, 'off');
    assert.equal(a.look().panel!.inputs[1]!.state, 'open', 'what was last read stays');
  });

  it('lets go of the panel when nobody looks, and some time after the last press', async () => {
    const a = make({ lookSec: 1 });
    a.connect();
    await until(() => fake.connected, 'connected');
    await until(() => !fake.connected && fake.goodbyes === 1, 'closed by itself');
    const c = make({ lookSec: 1 });
    c.connect();
    await until(() => fake.connected, 'connected');
    c.look(60);
    await new Promise((resolve) => setTimeout(resolve, 2200));
    assert.ok(fake.connected, 'kept for who will be back');
    c.close();
    await until(() => !fake.connected, 'closed');
    fake.goodbyes = 1;
    const b = make({ liveSec: 1 });
    b.connect();
    await seen(b, () => !fake.connected && fake.goodbyes === 2, 'closed with the page still open');
  });

  it('tries the connection again when the cloud does not hear the panel or drops it', async () => {
    fake.refusals.push('n', '?', 'n');
    const a = make();
    a.connect();
    await seen(a, (v) => v.connection === 'live', 'live at the fourth try');
    fake.drop();
    await seen(a, (v) => v.connection !== 'live', 'dropped');
    assert.equal((await seen(a, (v) => v.connection === 'live', 'live again')).failure, null);
    assert.equal(fake.sessions, 2);
  });

  it('gives up after a few tries, and at once when another app is connected', async () => {
    fake.refusals.push(...'nnnb');
    const a = make({ retries: 3 });
    a.connect();
    assert.equal((await seen(a, (v) => v.connection === 'off', 'off')).failure, 'notPolling');
    a.connect();
    assert.equal((await seen(a, (v) => v.connection === 'off', 'off')).failure, 'busy');
    assert.equal(fake.sessions, 0);
  });

  it('does not insist with credentials that were refused', async () => {
    for (const wrong of [{ userCode: '1111' }, { appPassword: 'wrong' }]) {
      const before = fake.sessions;
      const a = make({}, wrong);
      a.connect();
      assert.equal((await seen(a, (v) => v.connection === 'off', 'off')).failure, 'credentials');
      assert.equal(a.connect().connection, 'off');
      assert.equal(fake.sessions, before + 1);
      await until(() => !fake.connected, 'closed');
    }
  });
});
