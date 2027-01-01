import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { HomeLights } from '../../src/control/lights.ts';
import { HomeShutters } from '../../src/control/shutters.ts';
import type { Light, Room } from '../../src/hue/lights.ts';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import { createWebServer } from '../../src/web/server.ts';
import { lightRows, parseScreenCommand, shutterRows } from '../../src/web/watch-screens.ts';
import { FakeHue } from '../support/fake-hue.ts';
import { FakeTahoma } from '../support/fake-tahoma.ts';

const lamp = (id: string, on: boolean, brightness: number | null = 60, reachable = true): Light => ({ id, name: `Luce ${id}`, on, brightness, reachable });
const room = (id: string, lights: Light[], group: string | null = `g-${id}`): Room => ({ id, name: `Stanza ${id}`, group, lights, scenes: [] });
const labels = (r: { buttons?: { label: string; off?: string }[] }) => r.buttons?.map((b) => (b.off ? `(${b.label})` : b.label));

describe('watch screen commands', () => {
  it('reads those of the dashboard, and nothing else', () => {
    assert.deepEqual(parseScreenCommand('room:r-1:on'), { screen: 'lights', command: { room: 'r-1', on: true } });
    assert.deepEqual(parseScreenCommand('light:l_1:off'), { screen: 'lights', command: { light: 'l_1', on: false } });
    assert.deepEqual(parseScreenCommand('light:l1:60'), { screen: 'lights', command: { light: 'l1', brightness: 60 } });
    for (const move of ['open', 'stop', 'close']) assert.deepEqual(parseScreenCommand(`shutter:101:${move}`), { screen: 'shutters', command: { shutter: '101', move } });
    const no = ['', 'hot_water', 'room:r1', 'room:r1:0', 'room:r1:101', 'room:r1:-5', 'room:r1:toggle', 'scene:s1:on', 'shutter:101:my', 'shutter:101:50', 'shutter:101:on', 'shutter:101:openConfiguration', 'shutter:1/2:open', 'shutter::open', 'shutter:101:open\n', 'light:l1:on:off', `light:${'x'.repeat(65)}:on`, null, 7, ['room:r1:on'], { command: 'room:r1:on' }];
    for (const text of no) assert.equal(parseScreenCommand(text), null, JSON.stringify(text));
  });
});

describe('watch lights', () => {
  it('shows each room, then the lights of those with more than one', () => {
    const rows = lightRows([room('a', [lamp('1', true, 60), lamp('2', false, 90)]), room('b', [lamp('3', false)])]);
    assert.deepEqual(rows.map((r) => [r.title, r.detail, r.tone]), [
      ['Stanza a', '1 accesa su 2 · 60 %', 'on'],
      ['Stanza b', 'spenta', 'off'],
      ['Luce 1', 'accesa · 60 %', 'on'],
      ['Luce 2', 'spenta', 'off'],
    ]);
    assert.deepEqual(rows.map(labels), [['−', 'Spegni', '+'], ['Accendi'], ['−', 'Spegni', '+'], ['Accendi']]);
    assert.deepEqual(rows[0]!.buttons!.map((b) => b.command), ['room:a:35', 'room:a:off', 'room:a:85']);
    assert.ok(rows.every((r) => r.buttons!.every((b) => parseScreenCommand(b.command) && b.quick)));
  });

  it('keeps the brightness within its limits, and says nothing of a light without power', () => {
    const one = (l: Light) => lightRows([room('a', [l])])[0]!;
    const levels = (b: number) => one(lamp('1', true, b)).buttons!.map((x) => (x.off ? x.off : x.command.split(':')[2]));
    assert.deepEqual(levels(20), ['5', 'off', '45']);
    assert.deepEqual(levels(5), ['Già al minimo', 'off', '30']);
    assert.deepEqual(levels(100), ['75', 'off', 'Già al massimo']);
    assert.deepEqual([one(lamp('1', true, null)).detail, labels(one(lamp('1', true, null)))], ['accesa', ['Spegni']], 'on and off only');
    assert.deepEqual([one(lamp('1', true, 60, false)).detail, one(lamp('1', true, 60, false)).buttons], ['senza corrente', undefined]);
  });

  it('gives no button for all to the lights in no room', () => {
    assert.deepEqual(lightRows([room('none', [lamp('1', false), lamp('2', false)], null)]).map((r) => r.title), ['Luce 1', 'Luce 2']);
    assert.equal(lightRows([])[0]!.title, 'Nessuna luce');
  });
});

describe('watch shutters', () => {
  it('says the last command, never a position', () => {
    const now = Date.parse('2026-12-16T18:30:00+01:00') / 1000;
    const rows = shutterRows([{ id: '1', name: 'finestra camera', last: { move: 'close', ts: now - 60 } }, { id: '2', name: 'x', last: { move: 'open', ts: now - 86_400 } }, { id: '3', name: 'y', last: null }], now);
    assert.deepEqual(rows.map((r) => [r.title, r.detail]), [['Finestra camera', 'ultimo: chiudi, 18:29'], ['X', 'ultimo: apri, 15/12 18:30'], ['Y', 'nessun comando finora']]);
    assert.deepEqual(rows[0]!.buttons!.map((b) => [b.label, b.command]), [['Apri', 'shutter:1:open'], ['Ferma', 'shutter:1:stop'], ['Chiudi', 'shutter:1:close']]);
  });
});

describe('watch screens API', () => {
  let dir: string;
  let db: Db;
  let hue: FakeHue;
  let box: FakeTahoma;
  let servers: Server[];

  async function serve(control: boolean): Promise<string> {
    const tk = new TimeKeeper(() => true);
    const server = createWebServer({
      db,
      store: new Store(db, {}, tk, { maxPendingSec: 3600 }),
      acquisition: { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition,
      catalog: {},
      timeKeeper: tk,
      staticDir: tmpdir(),
      log: silentLogger,
      watchAccess: { verify: async (t) => (t === 'watch' ? 'orologio' : null) },
      lights: new HomeLights({ host: '127.0.0.1', httpPort: huePort, key: hue.key }, control, silentLogger),
      shutters: new HomeShutters(db, { host: '127.0.0.1', httpPort: boxPort, token: box.token }, control, silentLogger),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/watch`;
  }
  let huePort: number;
  let boxPort: number;
  // As it arrives from outside, with the watch's token.
  const OUTSIDE = { 'cf-connecting-ip': '203.0.113.7', 'cf-access-jwt-assertion': 'watch' };
  const read = async (url: string) => (await (await fetch(url, { headers: OUTSIDE })).json()) as any;
  const give = async (url: string, command: unknown, headers: Record<string, string> = OUTSIDE) => {
    const r = await fetch(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ command }) });
    // A refusal at the door is plain text.
    return { status: r.status, body: (r.headers.get('content-type')?.includes('json') ? await r.json() : null) as any };
  };
  const row = (answer: any, title: string) => answer.rows.find((r: any) => r.title === title);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-screens-'));
    db = openDb(join(dir, 's.db'));
    [hue, box] = [new FakeHue(), new FakeTahoma()];
    [huePort, boxPort] = await Promise.all([hue.start(), box.start()]);
    servers = [];
  });
  afterEach(async () => {
    for (const s of servers) {
      s.closeAllConnections();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    await Promise.all([hue.stop(), box.stop()]);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('has the three screens, and the home when asked for another', async () => {
    const url = await serve(true);
    const home = await read(url);
    assert.deepEqual([home.screen, home.screens], ['home', ['home', 'lights', 'shutters']]);
    const [lights, shutters, other] = await Promise.all(['lights', 'shutters', 'doors'].map((s) => read(`${url}?screen=${s}`)));
    assert.deepEqual([lights.title, lights.rows[0].title, shutters.title, shutters.rows[0].title], ['Luci', 'Camera', 'Persiane', 'Finestra camera']);
    assert.deepEqual([shutters.rows.length, other.screen], [3, 'home'], 'only the RTS shutters');
    assert.deepEqual([hue.changes, box.executions], [[], []], 'reading switches nothing');
  });

  it('switches and dims the lights, and shows them as they are after', async () => {
    const url = await serve(true);
    const off = row(await read(`${url}?screen=lights`), 'Soggiorno').buttons.find((b: any) => b.label === 'Spegni');
    const { body } = await give(url, off.command);
    assert.deepEqual([body.screen, body.outcome, row(body, 'Soggiorno').detail], ['lights', { done: true, message: '' }, 'tutte spente']);
    assert.deepEqual(hue.changes, [{ path: '/clip/v2/resource/grouped_light/group-Soggiorno', body: { on: { on: false } } }]);
    const dimmed = (await give(url, 'light:l1:45')).body;
    assert.equal(row(dimmed, 'Lampada').detail, 'accesa · 45 %');
    assert.deepEqual((await give(url, 'light:nobody:on')).body.outcome, { done: false, message: 'Luce non trovata' });
  });

  it('moves one shutter at a time, never what is not one', async () => {
    const url = await serve(true);
    const { body } = await give(url, 'shutter:102:close');
    assert.equal(body.screen, 'shutters');
    assert.match(row(body, 'Finestra camera').detail, /^ultimo: chiudi, \d\d:\d\d$/);
    await give(url, 'shutter:102:stop');
    assert.deepEqual(box.executions.map((e: any) => [e.actions.length, e.actions[0].deviceURL.split('/').at(-1), e.actions[0].commands[0].name]), [[1, '102', 'close'], [1, '102', 'stop']]);
    // The awning, a light, a shutter of another kind, one that was taken away.
    for (const id of ['104', '105', '106', '201', '202']) assert.deepEqual((await give(url, `shutter:${id}:open`)).body.outcome, { done: false, message: 'Persiana non trovata' }, id);
    assert.equal(box.executions.length, 2);
  });

  it('says on its own screen that a box does not answer', async () => {
    const url = await serve(true);
    box.broken = 500;
    await hue.stop();
    const [home, lights, shutters] = await Promise.all([read(url), read(`${url}?screen=lights`), read(`${url}?screen=shutters`)]);
    assert.equal(home.rows.some((r: any) => r.tone === 'bad' && r.title), false);
    assert.deepEqual(lights.rows, [{ title: 'Nessuna risposta', detail: 'Il Bridge Hue non risponde', tone: 'bad' }]);
    assert.equal(shutters.rows[0].title, 'Nessuna risposta');
    const { status, body } = await give(url, 'shutter:102:open');
    assert.deepEqual([status, body.outcome.done, body.outcome.message !== ''], [200, false, true]);
  });

  it('keeps its token to the watch, and its commands to who may give them', async () => {
    const url = await serve(true);
    assert.equal((await give(url, 'shutter:102:open', { 'cf-connecting-ip': '203.0.113.7' })).status, 403);
    for (const path of ['/api/lights', '/api/shutters']) assert.equal((await fetch(url.replace('/api/watch', path), { headers: OUTSIDE })).status, 403, path);
    for (const command of ['shutter:102:my', 'scene:s1:on', 'room:room-Camera:0']) assert.equal((await give(url, command)).status, 400, command);
    assert.deepEqual([hue.changes, box.executions], [[], []]);
  });

  it('has no screens where the dashboard may not command either', async () => {
    const url = await serve(false);
    const home = await read(`${url}?screen=shutters`);
    assert.deepEqual([home.screen, home.screens], [undefined, undefined]);
    for (const command of ['shutter:102:open', 'room:room-Camera:on']) assert.equal((await give(url, command)).status, 404, command);
    assert.deepEqual([hue.changes, box.executions], [[], []]);
  });
});
