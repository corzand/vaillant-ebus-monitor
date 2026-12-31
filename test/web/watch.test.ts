import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition, Health } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { RecircController } from '../../src/control/recirc.ts';
import { silentLogger } from '../../src/log.ts';
import { DEFAULT_SETTINGS } from '../../src/recirc/settings.ts';
import type { PlugReader } from '../../src/tuya/reader.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import type { OverviewAnswer, Problem } from '../../src/web/overview.ts';
import { createWebServer } from '../../src/web/server.ts';
import { orLate, watchAnswer, type WatchExtras } from '../../src/web/watch.ts';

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
const EXTRAS: WatchExtras = { recirc: { enabled: true, running: false, pipeTemp: 31.24, stuck: false, request: { block: null, waitSec: 0 } }, bathTemp: 21.31 };
const row = (o: OverviewAnswer, label: string, extras = EXTRAS) => watchAnswer(o, extras).rows.find((r) => r.label === label);

describe('watch rows', () => {
  it('gives the home in a few short rows', () => {
    assert.deepEqual(watchAnswer(overview(), EXTRAS), {
      v: 1,
      at: '15:07',
      rows: [
        { label: 'Pompa di calore', value: '0,62 kW', detail: 'mandata 27,1 °C · oggi 6,2 kWh', tone: 'on' },
        { label: 'Fotovoltaico oggi', value: '4,2 kWh', detail: 'casa 12,3 kWh · alle 13:15', tone: 'on' },
        { label: 'Bollitore', value: '0,41 kW', detail: 'oggi 1,8 kWh', tone: 'on' },
        { label: 'Tubo acqua calda', value: '31,2 °C', detail: 'pompa ferma', tone: 'off' },
        { label: 'Bagno', value: '21,3 °C', detail: 'termosifone fermo', tone: 'off' },
        { label: 'Esterna', value: '5,3 °C', tone: 'off' },
      ],
      action: { label: 'Acqua calda adesso', confirm: 'Accendo la pompa del ricircolo?' },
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
    const recirc = (over: object): WatchExtras => ({ ...EXTRAS, recirc: { enabled: true, running: false, pipeTemp: null, stuck: false, request: { block: null, waitSec: 0 }, ...over } });
    assert.deepEqual(row(overview(), 'Tubo acqua calda', recirc({ running: true })), { label: 'Tubo acqua calda', value: '—', detail: 'pompa accesa', tone: 'on' });
    assert.equal(row(overview(), 'Tubo acqua calda', recirc({ enabled: false }))!.detail, 'routine spenta');
    assert.equal(row(overview(), 'Tubo acqua calda', recirc({ stuck: true, running: true }))!.tone, 'bad');
    const heating = overview({ radiator: { powerW: 480, on: true, lastReadingTs: NOW, todayKwh: 1, yesterdayKwh: null } });
    assert.deepEqual([row(heating, 'Bagno')!.detail, row(heating, 'Bagno')!.tone], ['termosifone che scalda', 'on']);
  });

  it('offers hot water, or says why not now', () => {
    const answer = (block: NonNullable<WatchExtras['recirc']>['request']['block'], waitSec = 0) =>
      watchAnswer(overview(), { ...EXTRAS, recirc: { ...EXTRAS.recirc!, request: { block, waitSec } } });
    assert.equal(answer(null).action!.off, undefined);
    assert.equal(answer('warm').action!.off, 'Il tubo è già caldo: 31,2 °C');
    assert.equal(answer('running').action!.off, 'La pompa è già accesa');
    assert.equal(answer('pause', 421).action!.off, 'Pausa tra due giri: ancora 8 min');
    assert.equal(answer('off').action!.off, 'Routine del ricircolo spenta');
    assert.match(answer('stuck').action!.off!, /non si spegne/);
    assert.equal(watchAnswer(overview(), { ...EXTRAS, recirc: null }).action, undefined);
  });

  it('tells how the command went', () => {
    const outcome = (result: Parameters<typeof watchAnswer>[2]) => watchAnswer(overview(), EXTRAS, result).outcome;
    assert.equal(outcome(undefined), undefined);
    assert.deepEqual(outcome('started'), { done: true, message: 'Pompa accesa: acqua calda in 2–4 minuti' });
    assert.deepEqual(outcome('warm'), { done: false, message: 'Il tubo è già caldo: 31,2 °C' });
    assert.deepEqual(outcome('failed'), { done: false, message: 'La presa della pompa non risponde' });
    assert.match(outcome('late')!.message, /aggiorna tra poco/);
  });

  it('waits for a slow plug only so long', async () => {
    assert.equal(await orLate(Promise.resolve('started'), 1000), 'started');
    assert.equal(await orLate(new Promise(() => {}), 5), 'late');
    await assert.rejects(orLate(Promise.reject(new Error('x')), 1000), /x/);
  });

  it('leaves out what is not configured', () => {
    const labels = watchAnswer(overview({ house: null, dhw: null, radiator: null }), { recirc: null, bathTemp: null }).rows.map((r) => r.label);
    assert.deepEqual(labels, ['Pompa di calore', 'Esterna']);
  });

  it('keeps the texts short enough for a round screen', () => {
    for (const r of watchAnswer(overview({ problems: [{ kind: 'clock' }, { kind: 'anomaly', anomaly: 'running_above_shutdown', count: 1, lastTs: NOW }, { kind: 'clock' }] }), EXTRAS).rows) {
      assert.ok(r.value.length <= 14, r.value);
      assert.ok((r.detail ?? '').length <= 60, r.detail);
    }
    for (const block of ['off', 'stuck', 'running', 'warm', 'pause'] as const) {
      const { action } = watchAnswer(overview(), { ...EXTRAS, recirc: { ...EXTRAS.recirc!, request: { block, waitSec: 3600 } } });
      assert.ok(action!.off!.length <= 45, action!.off);
      assert.ok(action!.label.length <= 20 && action!.confirm.length <= 45);
    }
  });
});

describe('/api/watch', () => {
  let dir: string;
  let db: Db;
  let server: Server;
  let base: string;
  let control: RecircController;
  const commands: boolean[] = [];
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
      switchPump: async (on) => (commands.push(on), on),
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
    assert.equal(body.rows[0]!.label, 'Pompa di calore');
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

  it('gives hot water to who may ask, once, and only as asked', async () => {
    const post = async (token?: string, body = HOT_WATER, headers?: Record<string, string>) => {
      const r = await ask('/api/watch', token, 'POST', body, headers);
      return { status: r.status, body: r.status === 200 ? ((await r.json()) as any) : null };
    };
    assert.equal((await post()).status, 403);
    assert.equal((await post('forged.token')).status, 403);
    assert.equal((await post('watch.token', '{"command":"off"}')).status, 400);
    assert.equal((await post('watch.token', 'null')).status, 400);
    assert.equal((await post('watch.token', HOT_WATER, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post('watch.token', HOT_WATER, { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' })).status, 403);

    const off = await post('watch.token');
    assert.deepEqual([off.status, off.body.outcome], [200, { done: false, message: 'Routine del ricircolo spenta' }]);
    assert.deepEqual(commands, [], 'nothing switched so far');

    await control.update({ ...DEFAULT_SETTINGS, enabled: true }, Math.floor(Date.now() / 1000));
    const read = (await (await ask('/api/watch', 'watch.token')).json()) as any;
    assert.deepEqual(read.action, { label: 'Acqua calda adesso', confirm: 'Accendo la pompa del ricircolo?' });
    assert.equal(read.outcome, undefined, 'reading starts nothing');
    assert.deepEqual(commands, []);

    const on = await post('watch.token');
    assert.equal(on.body.v, 1);
    assert.equal(on.body.outcome.done, true);
    assert.equal(on.body.action.off, 'La pompa è già accesa');
    assert.equal(on.body.rows.find((r: any) => r.label === 'Tubo acqua calda').detail, 'pompa accesa');
    assert.deepEqual((await post('watch.token')).body.outcome, { done: false, message: 'La pompa è già accesa' });
    assert.deepEqual(commands, [true]);
  });
});
