import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { callFrame, read } from '../../watch/shared/messages.js';

/** The watch's side of Bluetooth, as the page sees it: only the last part that connected hears the phone. */
const watch = { ear: (_index: number, _data: ArrayBuffer) => {}, sent: [] as ArrayBuffer[] };
Object.assign(globalThis, { watchBle: { createConnect: (ear: typeof watch.ear) => (watch.ear = ear), send: (b: ArrayBuffer) => watch.sent.push(b) } });
const STUBS: Record<string, string> = {
  '@zos/ble': 'export const { createConnect, send } = globalThis.watchBle;',
  '@zos/timer': 'export const setTimeout = (...a) => globalThis.setTimeout(...a); export const clearTimeout = (t) => globalThis.clearTimeout(t);',
};
registerHooks({
  resolve: (name, context, next) =>
    name in STUBS ? { url: `watch:${name}`, format: 'module', shortCircuit: true } : next(name === './messages' ? './messages.js' : name, context),
  load: (url, context, next) => (url.startsWith('watch:') ? { format: 'module', source: STUBS[url.slice(6)], shortCircuit: true } : next(url, context)),
});
const { request, hangUp } = await import(new URL('../../watch/shared/request.js', import.meta.url).href);

const PORT = 7;
const HEADER = 16 + 66;
/** What the library on the phone sends back, in pieces of `size` bytes. */
function answer(id: number, result: unknown, size = 3518): ArrayBuffer[] {
  const json = Buffer.from(JSON.stringify({ jsonrpc: 'hmrpcv1', result }));
  const pieces: ArrayBuffer[] = [];
  for (let at = 0; at * size < json.length; at++) {
    const bytes = json.subarray(at * size, (at + 1) * size);
    const buffer = new ArrayBuffer(HEADER + bytes.length);
    const view = new DataView(buffer);
    view.setUint16(2, 4, true);
    view.setUint32(16, id, true);
    view.setUint32(16 + 12, at, true);
    view.setUint32(16 + 16, json.length, true);
    view.setUint32(16 + 20, bytes.length, true);
    view.setUint8(16 + 24, 2);
    view.setUint8(16 + 25, (at + 1) * size >= json.length ? 1 : 0);
    new Uint8Array(buffer).set(bytes, HEADER);
    pieces.push(buffer);
  }
  return pieces;
}
const hear = (...frames: ArrayBuffer[]) => frames.forEach((frame) => watch.ear(0, frame));
const shake = () => {
  const frame = new ArrayBuffer(17);
  new DataView(frame).setUint16(2, 1, true);
  new DataView(frame).setUint16(6, PORT, true);
  hear(frame);
};
/** The requests that left, as the phone reads them; the handshakes apart. */
const asked = () =>
  watch.sent
    .filter((b) => new DataView(b).getUint16(2, true) === 4)
    .map((b) => {
      const view = new DataView(b);
      return { port: view.getUint16(6, true), kind: view.getUint8(16 + 24), id: view.getUint32(16, true), body: JSON.parse(Buffer.from(b, HEADER).toString()) };
    });
const READ = { method: 'home.read' };

describe('watch requests to the phone', () => {
  beforeEach(() => {
    watch.sent = [];
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  });
  afterEach(() => {
    hangUp();
    mock.timers.reset();
  });

  it('asks after the handshake, and reads the answer, accents and all', async () => {
    const got = request(READ, true);
    assert.deepEqual(asked(), []);
    shake();
    const [one] = asked();
    assert.deepEqual({ ...one, id: 0 }, { port: PORT, kind: 1, id: 0, body: { jsonrpc: 'hmrpcv1', method: 'home.read' } });
    const home = { rows: [{ label: 'Tubo', value: '21,4 °C · 100%' }] };
    hear(...answer(one!.id, home));
    assert.deepEqual(await got, home);
  });

  it('puts together a long answer, in any order and with a piece twice', async () => {
    const got = request(READ, true);
    shake();
    const home = { rows: Array.from({ length: 40 }, (_, i) => ({ label: `Città ${i}` })) };
    // Small pieces: an accent falls across two of them.
    const pieces = answer(asked()[0]!.id, home, 7);
    hear(pieces.at(-1)!, pieces[0]!, pieces[0]!, ...pieces.slice(1, -1));
    assert.deepEqual(await got, home);
  });

  it('hears the phone even after a service connected', async () => {
    const got = request(READ, true);
    shake();
    // The service of the notifications connects: the answer goes to it.
    watch.ear = () => {};
    hear(...answer(asked()[0]!.id, { rows: [] }));
    mock.timers.tick(5000);
    shake();
    const [first, second] = asked();
    assert.notEqual(first!.id, second!.id);
    hear(...answer(second!.id, { rows: [1] }));
    assert.deepEqual(await got, { rows: [1] });
    assert.equal(asked().length, 2);
  });

  it('never sends a command twice, and hears its answer all the same', async () => {
    const got = request({ method: 'home.command', params: { command: 'shutter:3:close' } }, false);
    shake();
    shake();
    watch.ear = () => {};
    mock.timers.tick(10_000);
    shake();
    assert.equal(asked().length, 1);
    hear(...answer(asked()[0]!.id, { rows: [] }));
    assert.deepEqual(await got, { rows: [] });
  });

  it('sends a command as soon as the phone wakes up, in the order of the buttons', () => {
    const commands = ['shutter:3:close', 'shutter:3:stop'];
    for (const command of commands) void request({ method: 'home.command', params: { command } }, false).catch(() => {});
    mock.timers.tick(5000);
    shake();
    assert.deepEqual(asked().map((one) => one.body.params.command), commands);
  });

  it('gives up after 20 seconds, and knows whether the request left', async () => {
    const silent = assert.rejects(request(READ, true), { sent: false });
    mock.timers.tick(20_000);
    await silent;
    const unheard = assert.rejects(request(READ, true), { sent: true });
    shake();
    mock.timers.tick(20_000);
    await unheard;
    const connected = watch.sent.length;
    mock.timers.tick(60_000);
    assert.equal(watch.sent.length, connected, 'no more tries');
  });

  it('leaves alone calls and answers of others', async () => {
    const got = request(READ, true);
    shake();
    hear(callFrame(PORT, 1, { method: 'notice.news' }), ...answer(asked()[0]!.id + 1, { rows: ['other'] }), ...answer(asked()[0]!.id, { rows: ['mine'] }));
    assert.deepEqual(await got, { rows: ['mine'] });
  });

  it('is the only way from the watch: the library would connect once, and lose the phone to a service', () => {
    for (const file of ['app', 'page/index', 'app-service/notices', 'app-service/home', 'app-service/out', 'shared/phone', 'shared/request']) {
      assert.doesNotMatch(readFileSync(new URL(`../../watch/${file}.js`, import.meta.url), 'utf8'), /from '@zeppos/);
    }
    assert.notEqual(read(callFrame(PORT, 1, READ)), null);
  });
});
