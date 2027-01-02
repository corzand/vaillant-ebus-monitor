import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { AlarmControl, type AlarmPowers, type AreasCommand } from '../../src/control/alarm.ts';
import { silentLogger } from '../../src/log.ts';
import { HomeAlarm, type AlarmView } from '../../src/pyronix/alarm.ts';
import type { AlarmArea, PanelView } from '../../src/pyronix/documents.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import { createWebServer } from '../../src/web/server.ts';
import { alarmRows, areaOutcome, askAgainSec, gateOutcome, parseAlarmCommand } from '../../src/web/watch-alarm.ts';
import { layout } from '../../watch/shared/layout.js';
import { FakePyronix } from '../support/fake-pyronix.ts';

const BOTH: AlarmPowers = { areas: true, gate: 0 };
const NOW = 1_800_000_000;
const area = (id: number, name: string, state: AlarmArea['state'], more: Partial<AlarmArea> = {}): AlarmArea => ({ id, name, state, faults: [], canSet: true, canUnset: true, ...more });
const input = (id: number, name: string, state: 'open' | 'closed', areas: number[], omitted = false) => ({ id, name, state, omitted, areas });
const panel = (areas: AlarmArea[], more: Partial<PanelView> = {}): PanelView => ({ firmware: '10.0', levels: false, areas, inputs: [], outputs: [{ id: 0, name: 'Cancello', pulseSec: 3 }], faults: [], ...more });
const live = (p: PanelView): AlarmView => ({ connection: 'live', failure: null, panel: p, readTs: NOW });
const rowsOf = (view: AlarmView, powers = BOTH, gateTs: number | null = null) => alarmRows(view, powers, gateTs, NOW);

describe('watch alarm: commands', () => {
  it('reads one area or the gate, and nothing else', () => {
    assert.deepEqual(parseAlarmCommand('gate:0:press'), { gate: 0 });
    assert.deepEqual(parseAlarmCommand('area:2:set'), { areas: { action: 'set', areas: [2], force: false } });
    assert.deepEqual(parseAlarmCommand('area:2:force'), { areas: { action: 'set', areas: [2], force: true } });
    assert.deepEqual(parseAlarmCommand('area:7:unset'), { areas: { action: 'unset', areas: [7], force: false } });
    for (const text of ['gate:0:open', 'gate:256:press', 'gate::press', 'area:2:press', 'area:256:set', 'area:1,2:set', 'area:-1:set', 'area:2:set\n', 'AREA:2:set', '']) assert.equal(parseAlarmCommand(text), null, JSON.stringify(text));
  });

  it('says that it worked only when the panel did', () => {
    const set: AreasCommand = { action: 'set', areas: [0], force: false };
    for (const result of ['notReady', 'blocked', 'refused', 'unconfirmed', 'late', 'notConnected', 'busy', 'unknownArea', 'notAllowed', 'levels'] as const) {
      const { done, message } = areaOutcome(result, set);
      assert.ok(!done && message !== '', result);
    }
    assert.match(areaOutcome('done', set).message, /partito/, 'it is still counting down');
    assert.deepEqual(gateOutcome('sent'), { done: true, message: '' }, 'no line that would move the button');
    assert.equal(gateOutcome('notConnected').done, false);
  });
});

describe('watch alarm: rows', () => {
  it('offers each area what can be done with it, asking first', () => {
    const areas = [area(0, 'Casa', 'unset'), area(1, 'Notte', 'set'), area(2, 'Sala', 'setting'), area(3, 'Orto', 'alarm'), area(4, 'Torre', 'blocked'), area(5, 'Scala', null), area(6, 'Cella', 'set', { canUnset: false })];
    const rows = rowsOf(live(panel(areas))).slice(1, 8);
    assert.deepEqual(rows.map((r) => [r.title, r.detail, r.tone]), [
      ['Casa', 'disinserita', 'off'],
      ['Notte', 'inserita', 'on'],
      ['Sala', 'inserimento in corso…', 'warn'],
      ['Orto', 'IN ALLARME', 'bad'],
      ['Torre', 'ora non si può inserire', 'off'],
      ['Scala', 'stato sconosciuto', 'off'],
      ['Cella', 'inserita', 'on'],
    ]);
    const buttons = rows.map((r) => r.buttons?.[0]);
    assert.deepEqual(buttons.map((b) => b && (b.off ? null : b.command)), ['area:0:set', 'area:1:unset', 'area:2:unset', 'area:3:unset', null, 'area:5:unset', undefined]);
    for (const b of buttons) assert.ok(!b || (!b.quick && b.confirm.includes('?') && parseAlarmCommand(b.command)), JSON.stringify(b));
    assert.deepEqual(rowsOf(live(panel(areas)), { areas: false, gate: 0 }).filter((r) => r.buttons).length, 1, 'the gate only');
    assert.deepEqual(rowsOf(live(panel(areas, { levels: true }))).filter((r) => r.buttons).length, 1);
  });

  it('names what setting anyway would leave out', () => {
    const inputs = [input(0, 'Finestra studio', 'open', [0]), input(1, 'Porta', 'open', [0]), input(2, 'Garage', 'open', [1]), input(3, 'Cantina', 'open', [0], true)];
    const rows = rowsOf(live(panel([area(0, 'Casa', 'notReady')], { inputs, faults: ['Mains fail'] })));
    const [button] = rows[1]!.buttons!;
    assert.equal(rows[1]!.detail, 'non pronta: Finestra studio, Porta');
    assert.ok(button && !button.quick);
    assert.deepEqual([button.command, button.confirm], ['area:0:force', 'Inserire Casa senza Finestra studio e un altro?']);
    assert.deepEqual(rows.slice(2).map((r) => [r.title, r.detail]), [['Sensori', 'aperti o attivi: Finestra studio, Porta, Garage'], ['Esclusi dall’allarme', 'Cantina'], ['Guasti', 'Mains fail']]);
  });

  it("keeps the gate's button in its place, and shows no area that is not live", () => {
    const known = panel([area(0, 'Casa', 'set')]);
    const views: AlarmView[] = [
      { connection: 'connecting', failure: null, panel: null, readTs: null },
      { connection: 'connecting', failure: null, panel: known, readTs: NOW },
      { connection: 'off', failure: 'busy', panel: known, readTs: NOW },
      { connection: 'off', failure: null, panel: known, readTs: NOW },
    ];
    for (const view of views) {
      const rows = rowsOf(view);
      assert.deepEqual([rows.length, rows[0]!.title], [1, 'Cancello']);
      assert.ok(rows[0]!.buttons![0]!.off);
    }
    assert.match(rowsOf(views[2]!)[0]!.detail, /app Pyronix/);
    assert.deepEqual(views.map(askAgainSec), [2, 2, null, null], 'after a failure a person decides');
    const [gate] = rowsOf(live(known));
    const button = gate!.buttons![0]!;
    assert.ok(button.quick && button.holdMs! <= 1000 && !button.off);
    assert.deepEqual([rowsOf(live(known), BOTH, NOW - 5)[0]!.detail, rowsOf(live(known), BOTH, NOW - 61)[0]!.detail], ['comando inviato', 'come il telecomando']);
    // In pixels: the first button stays where it is from the first answer on, pressed or not.
    const measure = (text: string, size: number, width: number) => Math.ceil((text.length * size * 0.55) / width) * size * 1.3;
    const at = (rows: ReturnType<typeof rowsOf>, pending: string[] = []) => layout({ width: 466, height: 466, round: true }, { at: '07:05', title: 'Allarme', rows, pending, busy: false }, measure).find((i) => i.kind === 'button')!.y;
    assert.equal(new Set([at(rowsOf(views[0]!)), at(rowsOf(live(known))), at(rowsOf(live(known)), ['gate:0:press']), at(rowsOf(live(known), BOTH, NOW))]).size, 1);
  });

  it('has a row for the connection where there is no gate', () => {
    const none = { areas: true, gate: null };
    assert.deepEqual(rowsOf({ connection: 'connecting', failure: null, panel: null, readTs: null }, none), [{ title: 'Centrale', detail: 'mi collego, poi vibro…', tone: 'off' }]);
    assert.equal(rowsOf(live(panel([area(0, 'Casa', 'unset')])), none)[0]!.title, 'Casa');
    assert.equal(rowsOf(live(panel([], { outputs: [{ id: 0, name: 'Luce', pulseSec: null }] }))).some((r) => r.title === 'Luce'), false, 'an output that stays on is no button');
  });

  it('asks questions that fit the round screen, with the longest names', () => {
    const long = 'Un nome lunghissimo che nessuno darebbe mai';
    const inputs = Array.from({ length: 12 }, (_, i) => input(i, long, 'open', [0]));
    for (const a of [area(0, long, 'notReady'), area(0, long, 'set'), area(0, long, 'unset')]) {
      const button = rowsOf(live(panel([a], { inputs })))[1]!.buttons![0]!;
      assert.ok(!button.quick);
      const measure = (text: string, size: number, width: number) => Math.ceil((text.length * size * 0.55) / width) * size * 1.3;
      const [question] = layout({ width: 466, height: 466, round: true }, { asking: button, busy: false }, measure);
      // Its corners, inside the circle.
      assert.ok((question!.x - 233) ** 2 + (question!.y - 233) ** 2 <= 233 ** 2, `${button.confirm}: ${question!.y}`);
    }
  });
});

describe('watch alarm API', () => {
  let dir: string;
  let db: Db;
  let fake: FakePyronix;
  let alarm: HomeAlarm;
  let servers: Server[];
  const WATCH = { 'cf-connecting-ip': '203.0.113.7', 'cf-access-jwt-assertion': 'watch' };
  const ME = { 'cf-connecting-ip': '203.0.113.7', 'cf-access-jwt-assertion': 'me' };

  async function serve(onWatch = true): Promise<string> {
    const tk = new TimeKeeper(() => true);
    const server = createWebServer({
      db,
      store: new Store(db, {}, tk, { maxPendingSec: 3600 }),
      acquisition: { health: () => ({ ok: true }), latest: () => undefined } as unknown as Acquisition,
      catalog: {},
      timeKeeper: tk,
      staticDir: tmpdir(),
      log: silentLogger,
      access: { verify: async (t) => (t === 'me' ? 'me@example.org' : null) },
      watchAccess: { verify: async (t) => (t === 'watch' ? 'orologio' : null) },
      alarm,
      alarmControl: new AlarmControl(alarm, BOTH, silentLogger, 1),
      alarmOnWatch: onWatch,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/watch`;
  }
  const read = async (url: string, headers: Record<string, string> = WATCH) => (await (await fetch(url, { headers })).json()) as any;
  const give = async (url: string, command: string, headers: Record<string, string> = WATCH) => {
    const r = await fetch(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ command }) });
    return { status: r.status, body: (r.headers.get('content-type')?.includes('json') ? await r.json() : null) as any };
  };
  async function connected(url: string): Promise<any> {
    let body = await read(`${url}?screen=alarm`);
    for (let i = 0; i < 200 && body.again !== 4; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      body = await read(`${url}?screen=alarm&auto=1`);
    }
    assert.equal(body.again, 4, 'live');
    return body;
  }
  /** What reached the panel besides the logins. */
  const commands = () => fake.sent.filter((b) => b[0] !== 0x2c).map((b) => b.toString('hex'));

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-watch-alarm-'));
    db = openDb(join(dir, 'w.db'));
    fake = new FakePyronix();
    alarm = new HomeAlarm({ systemId: fake.systemId, appPassword: fake.appPassword, userCode: fake.userCode, deviceName: 'Casa', url: await fake.start() }, silentLogger, { retrySec: 0.02 });
    servers = [];
  });
  afterEach(async () => {
    alarm.close();
    for (const s of servers) {
      s.closeAllConnections();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    await fake.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('connects when a person comes to its screen, not with the home nor by itself', async () => {
    const url = await serve();
    assert.deepEqual((await read(url)).screens, ['home', 'alarm']);
    assert.equal((await read(`${url}?screen=alarm&auto=1`)).again, undefined);
    assert.equal(alarm.look().connection, 'off');
    const first = await read(`${url}?screen=alarm`);
    assert.deepEqual([first.screen, first.title, first.again, first.waiting, first.rows.length], ['alarm', 'Allarme', 2, true, 1]);
    const ready = await connected(url);
    assert.equal(ready.waiting, undefined);
    assert.deepEqual(ready.rows.map((r: any) => r.title), ['Cancello', 'Casa', 'Garage', 'Sensori', 'Esclusi dall’allarme']);
  });

  it('does not insist when the phone is connected to the panel', async () => {
    const url = await serve();
    fake.refusals.push('b');
    await read(`${url}?screen=alarm`);
    for (let i = 0; i < 100 && alarm.look().connection !== 'off'; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    const said = await read(`${url}?screen=alarm&auto=1`);
    assert.deepEqual([said.again, alarm.look().connection], [undefined, 'off']);
    assert.match(said.rows[0].detail, /app Pyronix/);
    await connected(url);
  });

  it('presses the gate twice, to move and to stop it, and sets and unsets an area', async () => {
    const url = await serve();
    await connected(url);
    const first = (await give(url, 'gate:0:press')).body;
    assert.deepEqual([first.screen, first.outcome, first.rows[0].detail], ['alarm', { done: true, message: '' }, 'comando inviato']);
    await new Promise((resolve) => setTimeout(resolve, 550));
    await give(url, 'gate:0:press');
    const set = (await give(url, 'area:0:set')).body;
    assert.ok(set.outcome.done && /^inserit|^inserimento/.test(set.rows[1].detail), set.rows[1].detail);
    assert.ok((await give(url, 'area:0:unset')).body.outcome.done);
    assert.deepEqual(commands(), ['310001', '310001', '2d0100', '2f0100']);
    assert.equal((await give(url, 'area:1:unset')).body.outcome.done, false, 'not of this user');
    assert.equal(commands().length, 4);
  });

  it('sends nothing without a connection, not even later: it connects, and the person presses again', async () => {
    const url = await serve();
    const { body } = await give(url, 'gate:0:press');
    assert.deepEqual([body.outcome.done, body.again], [false, 2]);
    assert.match(body.outcome.message, /riprova/);
    await connected(url);
    assert.deepEqual(commands(), []);
  });

  it('is there only when told, and only for a token', async () => {
    const off = await serve(false);
    assert.deepEqual([(await read(`${off}?screen=alarm`)).screens, (await give(off, 'gate:0:press')).status, (await give(off, 'area:0:unset')).status], [undefined, 404, 404]);
    const url = await serve();
    // The home network, where nobody logs in; a forged token on it; another site's page with the dashboard's login.
    for (const who of [{}, { 'cf-access-jwt-assertion': 'forged' }, { ...ME, 'sec-fetch-site': 'cross-site' }] as Record<string, string>[]) {
      assert.equal((await read(`${url}?screen=alarm`, who)).screens, undefined, JSON.stringify(who));
      assert.ok([403, 404].includes((await give(url, 'gate:0:press', who)).status));
    }
    assert.equal((await give(url, 'gate:0:press', { 'cf-connecting-ip': '203.0.113.7' })).status, 403);
    assert.equal((await fetch(url.replace('/api/watch', '/api/alarm'), { headers: WATCH })).status, 403, "the dashboard's own routes stay closed to the watch");
    assert.equal(fake.sessions, 0);
    assert.deepEqual((await read(url, ME)).screens, ['home', 'alarm']);
  });
});
