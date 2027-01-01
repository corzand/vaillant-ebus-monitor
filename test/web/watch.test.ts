import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition, Health } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { AwaySwitch } from '../../src/control/away.ts';
import { RadiatorController } from '../../src/control/radiator.ts';
import { RecircController } from '../../src/control/recirc.ts';
import { silentLogger } from '../../src/log.ts';
import { DEFAULT_SETTINGS as RADIATOR_DEFAULTS } from '../../src/radiator/settings.ts';
import { DEFAULT_SETTINGS } from '../../src/recirc/settings.ts';
import type { PlugReader } from '../../src/tuya/reader.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import type { OverviewAnswer, Problem } from '../../src/web/overview.ts';
import { createWebServer } from '../../src/web/server.ts';
import { orLate, WATCH_COMMANDS } from '../../src/web/watch-commands.ts';
import { watchAnswer, type CommandOutcome, type WatchExtras } from '../../src/web/watch.ts';

// Thursday 10 December 2026, 15:07 in Rome.
const NOW = Date.UTC(2026, 11, 10, 14, 7) / 1000;
const day = (pvKwh: number, houseKwh: number) => ({ quarters: 52, houseKwh, pvKwh, importKwh: 0, exportKwh: 0, carsKwh: 0, eur: null });

const overview = (over: Partial<OverviewAnswer> = {}): OverviewAnswer =>
  ({
    now: NOW,
    problems: [],
    process: { ts: NOW - 30, values: { compressorModulation: 40, electricPower: 0.62, flowTemp: 27.12, outdoorTemp: 5.25 } },
    heatPump: { today: { electricKwh: 6.24, compressorKwh: 5 } },
    house: { until: NOW - 7200 + 480, today: day(4.21, 12.3), yesterday: null },
    dhw: { powerW: 412, lastReadingTs: NOW - 20, todayKwh: 1.84, yesterdayKwh: 1 },
    radiator: { powerW: 0, on: true, lastReadingTs: NOW - 20, todayKwh: 0.5, yesterdayKwh: null },
    ...over,
  }) as unknown as OverviewAnswer;
const EXTRAS: WatchExtras = {
  recirc: { enabled: true, running: false, byWatch: false, pipeTemp: 31.24, stuck: false, request: { block: null, waitSec: 0 } },
  radiator: { running: false, boostUntil: null, target: 21.5, block: null, offTs: null },
  away: { outSince: null, asked: null },
  bathTemp: 21.31,
};
const row = (o: OverviewAnswer, label: string, extras = EXTRAS) => watchAnswer(o, extras).rows.find((r) => r.label === label);

describe('watch rows', () => {
  it('gives the home in a few short rows', () => {
    assert.deepEqual(watchAnswer(overview(), EXTRAS), {
      v: 1,
      at: '15:07',
      rows: [
        { label: 'Tubo acqua calda', value: '31,2 °C', detail: 'pompa ferma', tone: 'off' },
        {
          label: 'Bagno',
          value: '21,3 °C',
          detail: 'termosifone fermo',
          tone: 'off',
          button: { command: 'radiator', label: 'Scalda 30 min', tone: 'go', confirm: 'Scaldo il bagno per 30 minuti?', yes: 'Scalda', busy: 'Accendo il termosifone…' },
        },
        { label: 'Presenza', value: 'In casa', tone: 'off', button: { command: 'going_out', label: 'Usciamo', tone: 'plain', busy: 'Segno che siete fuori…' } },
        { label: 'Pompa di calore', value: '0,62 kW', detail: 'mandata 27,1 °C · oggi 6,2 kWh', tone: 'on' },
        { label: 'Fotovoltaico oggi', value: '4,2 kWh', detail: 'casa 12,3 kWh · alle 13:15', tone: 'on' },
        { label: 'Bollitore', value: '0,41 kW', detail: 'oggi 1,8 kWh', tone: 'on' },
        { label: 'Esterna', value: '5,3 °C', tone: 'off' },
      ],
      button: { command: 'hot_water', label: 'Acqua calda adesso', tone: 'go', confirm: 'Accendo la pompa del ricircolo?', yes: 'Accendi', busy: 'Accendo la pompa…' },
    });
  });

  it('puts the problems first, the first two by name, red when one is serious', () => {
    const problems: Problem[] = [
      { kind: 'plug', device: 'dhw', lastReadingTs: null },
      { kind: 'bus_down', lastSuccessAgeSec: 900 },
      { kind: 'anomaly', anomaly: 'short_cycle', count: 2, lastTs: NOW },
    ];
    assert.deepEqual(watchAnswer(overview({ problems }), EXTRAS).rows[0], { label: 'Attenzione', value: '3 avvisi', detail: 'presa bollitore muta · bus eBUS fermo…', tone: 'bad' });
    assert.deepEqual(watchAnswer(overview({ problems: problems.slice(2) }), EXTRAS).rows[0], { label: 'Attenzione', value: '1 avviso', detail: 'ciclo corto', tone: 'warn' });
  });

  it('does not pass an old bus reading for the present', () => {
    const old = overview({ process: { ts: NOW - 3600, values: { compressorModulation: 40, electricPower: 0.6, flowTemp: 27, outdoorTemp: 5 } } });
    assert.deepEqual(row(old, 'Pompa di calore'), { label: 'Pompa di calore', value: 'Nessun dato', detail: 'oggi 6,2 kWh', tone: 'warn' });
    assert.equal(row(old, 'Esterna')!.value, '—');
    assert.equal(row(overview({ process: null }), 'Pompa di calore')!.value, 'Nessun dato');
  });

  it('says what is at rest, and what does not answer', () => {
    const rest = overview({
      process: { ts: NOW, values: { compressorModulation: 0, electricPower: 0, flowTemp: 24, outdoorTemp: 9 } },
      dhw: { powerW: 3, lastReadingTs: NOW, todayKwh: 0, yesterdayKwh: 0 },
      house: { until: null, today: null, yesterday: null },
    });
    assert.deepEqual([row(rest, 'Pompa di calore')!.value, row(rest, 'Pompa di calore')!.tone], ['Ferma', 'off']);
    assert.deepEqual([row(rest, 'Bollitore')!.value, row(rest, 'Bollitore')!.tone], ['Fermo', 'off']);
    assert.deepEqual(row(rest, 'Fotovoltaico oggi'), { label: 'Fotovoltaico oggi', value: '—', detail: 'dati non ancora arrivati', tone: 'off' });
    assert.equal(row(overview({ dhw: { powerW: null, lastReadingTs: null, todayKwh: 0, yesterdayKwh: 0 } }), 'Bollitore')!.value, 'Nessun dato');
  });

  it('follows the recirculation pump and the radiator', () => {
    const recirc = (over: object): WatchExtras => ({ ...EXTRAS, recirc: { ...EXTRAS.recirc!, pipeTemp: null, ...over } });
    assert.deepEqual(row(overview(), 'Tubo acqua calda', recirc({ running: true })), { label: 'Tubo acqua calda', value: '—', detail: 'pompa accesa', tone: 'on' });
    assert.equal(row(overview(), 'Tubo acqua calda', recirc({ enabled: false }))!.detail, 'routine spenta');
    assert.equal(row(overview(), 'Tubo acqua calda', recirc({ stuck: true, running: true }))!.tone, 'bad');
    const heating = overview({ radiator: { powerW: 480, on: true, lastReadingTs: NOW, todayKwh: 1, yesterdayKwh: null } });
    assert.deepEqual([row(heating, 'Bagno')!.detail, row(heating, 'Bagno')!.tone], ['termosifone che scalda', 'on']);
  });

  it('offers hot water, says why not now, and stops what the watch had started', () => {
    const answer = (block: NonNullable<WatchExtras['recirc']>['request']['block'], over: object = {}) =>
      watchAnswer(overview(), { ...EXTRAS, recirc: { ...EXTRAS.recirc!, request: { block, waitSec: 421 }, ...over } }).button!;
    assert.equal(answer(null).off, undefined);
    assert.equal(answer('warm').off, 'Il tubo è già caldo: 31,2 °C');
    assert.equal(answer('pause').off, 'In pausa per altri 8 min');
    assert.equal(answer('off').off, 'Routine del ricircolo spenta');
    assert.match(answer('stuck').off!, /non si spegne/);
    const routine = answer('running', { running: true });
    assert.deepEqual([routine.command, routine.off], ['hot_water', 'La pompa è già accesa'], 'a run of the routine is left alone');
    const ours = answer('running', { running: true, byWatch: true });
    assert.deepEqual([ours.command, ours.off, ours.confirm], ['hot_water_stop', undefined, undefined]);
    assert.equal(watchAnswer(overview(), { ...EXTRAS, recirc: null }).button, undefined);
  });

  it('offers to heat the bathroom, says why not now, and stops it', () => {
    const bath = (over: object, o = overview()) => row(o, 'Bagno', { ...EXTRAS, radiator: { ...EXTRAS.radiator!, ...over } })!;
    const off = (block: string) => bath({ block }).button!.off;
    assert.equal(off('warm'), 'Bagno già ai 21,5 °C impostati');
    assert.equal(off('running'), 'Il termosifone è già acceso');
    assert.equal(off('no_temp'), 'Manca la temperatura del bagno');
    assert.equal(off('off'), 'Routine del termosifone spenta');
    assert.match(off('long')!, /controlla il sensore/);
    const on = bath({ running: true, boostUntil: NOW + 1800 });
    assert.deepEqual([on.detail, on.tone, on.button!.command, on.button!.off], ['scalda fino alle 15:37', 'on', 'radiator_stop', undefined]);
    assert.equal(bath({ boostUntil: NOW + 1800 }).detail, 'termosifone pronto fino alle 15:37', 'warm enough for now');
    // Just switched off: the last reading of the plug still says it heats.
    const drawing = overview({ radiator: { powerW: 480, on: true, lastReadingTs: NOW - 20, todayKwh: 1, yesterdayKwh: null } });
    assert.equal(bath({ offTs: NOW - 5 }, drawing).detail, 'termosifone fermo');
    assert.equal(bath({ offTs: NOW - 60 }, drawing).detail, 'termosifone che scalda');
    assert.equal(row(overview(), 'Bagno', { ...EXTRAS, radiator: null })!.button, undefined);
  });

  it('says who is at home, and since when they are out', () => {
    const out = (since: number) => row(overview(), 'Presenza', { ...EXTRAS, away: { outSince: since, asked: null } })!;
    assert.deepEqual(out(NOW - 3600), { label: 'Presenza', value: 'Fuori casa', detail: 'dalle 14:07', tone: 'off', button: { command: 'back_home', label: 'Siamo tornati', tone: 'plain', busy: 'Segno che siete in casa…' } });
    assert.equal(out(NOW - 86_400).detail, 'dal 09/12, 15:07');
    assert.equal(row(overview(), 'Presenza', { ...EXTRAS, away: null }), undefined);
  });

  it('puts a question before everything but the problems, with its two answers', () => {
    const answer = (lastSeen: number | null) => watchAnswer(overview({ problems: [{ kind: 'clock' }] }), { ...EXTRAS, away: { outSince: null, asked: { ts: NOW - 60, lastSeen }, checkSec: 60 } });
    const { rows, notice, checkSec } = answer(NOW - 3700);
    assert.deepEqual([notice, checkSec], [{ id: String(NOW - 60), title: 'Siete in casa?', text: 'Il termosifone scalda il bagno: nessun movimento dalle 14:05.' }, 60]);
    assert.deepEqual(rows.slice(0, 3).map((r) => [r.label, r.value, r.button?.command, r.button?.label]), [
      ['Attenzione', '1 avviso', undefined, undefined],
      ['Domanda', 'Siete in casa?', 'back_home', 'Siamo in casa'],
      ['Presenza', 'In casa', 'going_out', 'Siamo fuori'],
    ]);
    assert.equal(rows[1]!.detail, 'nessun movimento dalle 14:05');
    assert.equal(answer(null).rows[1]!.detail, 'nessun movimento in bagno');
    // Nothing asked: when to look again, and nothing to show. No questions in this home: neither.
    const without = (checkSec?: number) => Object.keys(watchAnswer(overview(), { ...EXTRAS, away: { outSince: null, asked: null, checkSec } })).filter((k) => k === 'notice' || k === 'checkSec');
    assert.deepEqual([without(900), without()], [['checkSec'], []]);
    assert.equal(rows.filter((r) => r.label === 'Presenza').length, 1);
  });

  it('tells how each command went', () => {
    const extras: WatchExtras = { ...EXTRAS, radiator: { ...EXTRAS.radiator!, boostUntil: NOW + 1800 } };
    const outcome = (command: CommandOutcome['command'], result: CommandOutcome['result']) => watchAnswer(overview(), extras, { command, result }).outcome!;
    assert.equal(watchAnswer(overview(), EXTRAS).outcome, undefined);
    assert.deepEqual(outcome('hot_water', 'started'), { done: true, message: 'Pompa accesa: acqua calda in 2–4 minuti' });
    assert.deepEqual(outcome('hot_water', 'warm'), { done: false, message: 'Il tubo è già caldo: 31,2 °C' });
    assert.deepEqual(outcome('hot_water', 'failed'), { done: false, message: 'La presa della pompa non risponde' });
    assert.deepEqual(outcome('hot_water_stop', 'stopped'), { done: true, message: 'Pompa spenta' });
    assert.match(outcome('hot_water_stop', 'stuck').message, /continuo a provare/);
    assert.deepEqual(outcome('radiator', 'started'), { done: true, message: 'Termosifone acceso, al massimo fino alle 15:37' });
    assert.deepEqual(outcome('radiator', 'failed'), { done: false, message: 'Il termosifone non risponde' });
    assert.deepEqual(outcome('radiator', 'warm'), { done: false, message: 'Bagno già ai 21,5 °C impostati' });
    assert.deepEqual(outcome('radiator_stop', 'stopped'), { done: true, message: 'Termosifone spento' });
    assert.equal(outcome('radiator_stop', 'failed').done, false);
    assert.equal(outcome('going_out', 'done').done, true);
    assert.deepEqual(outcome('back_home', 'failed'), { done: false, message: 'La ciabatta non risponde' });
    for (const command of WATCH_COMMANDS) assert.deepEqual(outcome(command, 'late'), { done: false, message: 'Tarda a rispondere: aggiorna tra poco' });
  });

  it('waits for a slow plug only so long', async () => {
    assert.equal(await orLate(Promise.resolve('started'), 1000), 'started');
    assert.equal(await orLate(new Promise(() => {}), 5), 'late');
    await assert.rejects(orLate(Promise.reject(new Error('x')), 1000), /x/);
  });

  it('leaves out what is not configured', () => {
    const labels = watchAnswer(overview({ house: null, dhw: null, radiator: null }), { recirc: null, radiator: null, away: null, bathTemp: null }).rows.map((r) => r.label);
    assert.deepEqual(labels, ['Pompa di calore', 'Esterna']);
  });

  it('keeps the texts short enough for a round screen', () => {
    for (const r of watchAnswer(overview({ problems: [{ kind: 'clock' }, { kind: 'anomaly', anomaly: 'running_above_shutdown', count: 1, lastTs: NOW }, { kind: 'clock' }] }), EXTRAS).rows) {
      assert.ok(r.value.length <= 14, r.value);
      assert.ok((r.detail ?? '').length <= 60, r.detail);
    }
    const pump = (['off', 'stuck', 'running', 'warm', 'pause'] as const).map((block) => watchAnswer(overview(), { ...EXTRAS, recirc: { ...EXTRAS.recirc!, request: { block, waitSec: 3600 } } }).button!);
    const bath = (['off', 'running', 'long', 'no_temp', 'warm'] as const).map((block) => row(overview(), 'Bagno', { ...EXTRAS, radiator: { ...EXTRAS.radiator!, block } })!.button!);
    for (const b of [...pump, ...bath]) {
      assert.ok(b.off!.length <= 45, b.off);
      assert.ok(b.label.length <= 20 && b.confirm!.length <= 45 && b.busy.length <= 45, b.label);
    }
  });
});

describe('/api/watch', () => {
  let dir: string;
  let db: Db;
  let server: Server;
  let base: string;
  let control: RecircController;
  let radiator: RadiatorController;
  let question: { ts: number; lastSeen: number | null } | null = null;
  /** What was switched: the pump, the radiator and the "away" outlet. */
  const commands: string[] = [];
  let awayOn: boolean | null = false;
  const HEALTHY: Health = { ok: true, clockSynced: true, busDown: false, lastSuccessAgeSec: 5, lastFlushError: null };
  const verifier = (token: string, who: string) => ({ verify: async (t: string) => (t === token ? who : null) });
  const ask = (path: string, token?: string, method = 'GET', body?: string, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
    fetch(base + path, {
      method,
      headers: { 'cf-connecting-ip': '203.0.113.7', ...(token ? { 'cf-access-jwt-assertion': token } : {}), ...(body ? headers : {}) },
      ...(body ? { body } : {}),
    });
  const HOT_WATER = JSON.stringify({ command: 'hot_water' });

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-watch-'));
    db = openDb(join(dir, 'w.db'));
    const tk = new TimeKeeper(() => true);
    control = new RecircController({
      db,
      reader: { status: () => ({ lastReadingTs: null, lastReading: null, failuresInARow: 0, lastError: null }), exclusive: (fn: () => Promise<unknown>) => fn() } as unknown as PlugReader,
      motionStreaming: () => true,
      notifier: { send: async () => {} },
      log: silentLogger,
      switchPump: async (on) => (commands.push(`pump ${on}`), on),
    });
    const away = new AwaySwitch({
      db,
      strip: {
        awayOn: () => awayOn,
        turnOnAway: async () => (commands.push('away true'), (awayOn = true)),
        turnOffAway: async () => (commands.push('away false'), (awayOn = false)),
      },
      lastMotion: () => null,
      log: silentLogger,
    });
    const at = () => Math.floor(Date.now() / 1000);
    radiator = new RadiatorController({
      db,
      on: async () => (commands.push('radiator true'), 900),
      off: async () => void commands.push('radiator false'),
      isOn: async () => true,
      reader: { status: () => ({ lastReadingTs: null, lastReading: null, failuresInARow: 0, lastError: null }), exclusive: (fn) => fn() },
      room: () => ({ lastTs: at(), lastTemp: 18, changedTs: at(), battery: 80, failuresInARow: 0, lastError: null }),
      lastMotion: () => null,
      away,
      notifier: { send: async () => {} },
      log: silentLogger,
    });
    server = createWebServer({
      db,
      store: new Store(db, {}, tk, { maxPendingSec: 3600 }),
      acquisition: { health: () => HEALTHY, latest: () => undefined } as unknown as Acquisition,
      catalog: {},
      timeKeeper: tk,
      staticDir: dir,
      log: silentLogger,
      access: verifier('dashboard.token', 'me@example.com'),
      watchAccess: verifier('watch.token', 'abc.access'),
      recircControl: control,
      radiatorControl: radiator,
      away,
      question: { pending: () => question, checkSec: () => 900 },
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers the watch, the dashboard and the home network, and nobody else', async () => {
    const r = await ask('/api/watch', 'watch.token');
    assert.equal(r.status, 200);
    const body = (await r.json()) as { v: number; rows: { label: string }[] };
    assert.equal(body.v, 1);
    assert.equal(body.rows[0]!.label, 'Tubo acqua calda');
    assert.equal((await ask('/api/watch', 'dashboard.token')).status, 200);
    assert.equal((await fetch(`${base}/api/watch`)).status, 200);
    assert.equal((await ask('/api/watch')).status, 403);
    assert.equal((await ask('/api/watch', 'forged.token')).status, 403);
  });

  it('opens nothing else to the watch: no other page, no other command', async () => {
    for (const path of ['/', '/api/now', '/api/overview', '/api/recirc', '/api/watch/', '/health', '/api/watch/../now', '/api//watch']) {
      assert.equal((await ask(path, 'watch.token')).status, 403, path);
    }
    for (const path of ['/api/notes', '/api/client-error', '/api/recirc/settings', '/api/recirc/simulate', '/api/radiator/routine/settings', '/api/radiator/routine/boost', '/api/watch/', '/api/watch/hot_water']) {
      assert.equal((await ask(path, 'watch.token', 'POST', HOT_WATER)).status, 403, path);
    }
    for (const method of ['PUT', 'DELETE', 'PATCH']) assert.equal((await ask('/api/watch', 'watch.token', method)).status, 403, method);
  });

  const post = async (token?: string, body = HOT_WATER, headers?: Record<string, string>) => {
    const r = await ask('/api/watch', token, 'POST', body, headers);
    return { status: r.status, body: r.status === 200 ? ((await r.json()) as any) : null };
  };
  const give = async (command: string) => (await post('watch.token', JSON.stringify({ command }))).body;
  const rowOf = (answer: any, label: string) => answer.rows.find((r: any) => r.label === label);

  it('takes commands only from who may give them, and only those it knows', async () => {
    assert.equal((await post()).status, 403);
    assert.equal((await post('forged.token')).status, 403);
    for (const body of ['{"command":"off"}', '{"command":"toString"}', '{"command":["hot_water"]}', '{}', 'null']) assert.equal((await post('watch.token', body)).status, 400, body);
    assert.equal((await post('watch.token', HOT_WATER, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post('watch.token', HOT_WATER, { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.deepEqual(commands, []);
  });

  it('switches nothing while the routines are off', async () => {
    assert.deepEqual((await give('hot_water')).outcome, { done: false, message: 'Routine del ricircolo spenta' });
    assert.deepEqual((await give('radiator')).outcome, { done: false, message: 'Routine del termosifone spenta' });
    assert.equal((await give('hot_water_stop')).outcome.done, false);
    assert.equal((await give('radiator_stop')).outcome.done, false);
    assert.deepEqual(commands, []);
  });

  it('gives hot water once, and stops it', async () => {
    await control.update({ ...DEFAULT_SETTINGS, enabled: true }, Math.floor(Date.now() / 1000));
    const read = (await (await ask('/api/watch', 'watch.token')).json()) as any;
    assert.deepEqual([read.button.command, read.button.off, read.outcome], ['hot_water', undefined, undefined]);
    assert.deepEqual(commands, [], 'reading starts nothing');

    const on = await give('hot_water');
    assert.equal(on.v, 1);
    assert.equal(on.outcome.done, true);
    assert.equal(on.button.command, 'hot_water_stop');
    assert.equal(rowOf(on, 'Tubo acqua calda').detail, 'pompa accesa');
    assert.deepEqual((await give('hot_water')).outcome, { done: false, message: 'La pompa è già accesa' });
    assert.deepEqual(commands, ['pump true']);

    const off = await give('hot_water_stop');
    assert.deepEqual([off.outcome, off.button.off], [{ done: true, message: 'Pompa spenta' }, 'In pausa per altri 10 min']);
    assert.deepEqual(commands, ['pump true', 'pump false']);
  });

  it('heats the bathroom, stops it, and follows who goes out and comes back', async () => {
    commands.length = 0;
    // No hours at all: whatever heats was asked for, whenever the tests run.
    await radiator.update({ ...RADIATOR_DEFAULTS, workdays: [], holidays: [], enabled: true }, Math.floor(Date.now() / 1000));
    const on = await give('radiator');
    assert.equal(on.outcome.done, true);
    assert.equal(rowOf(on, 'Bagno').button.command, 'radiator_stop');
    const off = await give('radiator_stop');
    assert.deepEqual([off.outcome.message, rowOf(off, 'Bagno').button.command], ['Termosifone spento', 'radiator']);
    assert.deepEqual(commands, ['radiator true', 'radiator false']);

    await give('radiator');
    commands.length = 0;
    const out = await give('going_out');
    assert.deepEqual([out.outcome.done, rowOf(out, 'Presenza').value], [true, 'Fuori casa']);
    assert.deepEqual(commands, ['away true', 'radiator false'], 'the radiator goes off at once');
    const back = await give('back_home');
    assert.deepEqual([back.outcome.done, rowOf(back, 'Presenza').value], [true, 'In casa']);
    assert.deepEqual(commands, ['away true', 'radiator false', 'away false']);
  });

  it('shows the question while it waits', async () => {
    const first = async () => ((await (await ask('/api/watch', 'watch.token')).json()) as any).rows[0];
    assert.notEqual((await first()).value, 'Siete in casa?');
    question = { ts: 0, lastSeen: 0 };
    assert.equal((await first()).value, 'Siete in casa?');
    question = null;
  });

  it('refuses a command for what is not there', async () => {
    const tk = new TimeKeeper(() => true);
    const bare = createWebServer({ db, store: new Store(db, {}, tk, { maxPendingSec: 3600 }), acquisition: { health: () => HEALTHY, latest: () => undefined } as unknown as Acquisition, catalog: {}, timeKeeper: tk, staticDir: dir, log: silentLogger });
    await new Promise<void>((resolve) => bare.listen(0, '127.0.0.1', resolve));
    try {
      for (const command of WATCH_COMMANDS) {
        const r = await fetch(`http://127.0.0.1:${(bare.address() as AddressInfo).port}/api/watch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command }) });
        assert.equal(r.status, 404, command);
      }
    } finally {
      await new Promise<void>((resolve) => bare.close(() => resolve()));
    }
  });
});
