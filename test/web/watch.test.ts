import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Acquisition, Health } from '../../src/acquisition/acquisition.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { Store } from '../../src/store/store.ts';
import type { OverviewAnswer, Problem } from '../../src/web/overview.ts';
import { createWebServer } from '../../src/web/server.ts';
import { watchAnswer, type WatchExtras } from '../../src/web/watch.ts';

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
const EXTRAS: WatchExtras = { recirc: { enabled: true, running: false, pipeTemp: 31.24, stuck: false }, bathTemp: 21.31 };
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
    const recirc = (over: object): WatchExtras => ({ ...EXTRAS, recirc: { enabled: true, running: false, pipeTemp: null, stuck: false, ...over } });
    assert.deepEqual(row(overview(), 'Tubo acqua calda', recirc({ running: true })), { label: 'Tubo acqua calda', value: '—', detail: 'pompa accesa', tone: 'on' });
    assert.equal(row(overview(), 'Tubo acqua calda', recirc({ enabled: false }))!.detail, 'routine spenta');
    assert.equal(row(overview(), 'Tubo acqua calda', recirc({ stuck: true, running: true }))!.tone, 'bad');
    const heating = overview({ radiator: { powerW: 480, on: true, lastReadingTs: NOW, todayKwh: 1, yesterdayKwh: null } });
    assert.deepEqual([row(heating, 'Bagno')!.detail, row(heating, 'Bagno')!.tone], ['termosifone che scalda', 'on']);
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
  });
});

describe('GET /api/watch', () => {
  let dir: string;
  let db: Db;
  let server: Server;
  let base: string;
  const HEALTHY: Health = { ok: true, clockSynced: true, busDown: false, lastSuccessAgeSec: 5, lastFlushError: null };
  const verifier = (token: string, who: string) => ({ verify: async (t: string) => (t === token ? who : null) });
  const ask = (path: string, token?: string, method = 'GET') =>
    fetch(base + path, { method, headers: { 'cf-connecting-ip': '203.0.113.7', ...(token ? { 'cf-access-jwt-assertion': token } : {}) } });

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-watch-'));
    db = openDb(join(dir, 'w.db'));
    const tk = new TimeKeeper(() => true);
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

  it('opens nothing else to the watch: no other page, no command', async () => {
    for (const path of ['/', '/api/now', '/api/overview', '/api/recirc', '/api/watch/', '/health', '/api/watch/../now', '/api//watch']) {
      assert.equal((await ask(path, 'watch.token')).status, 403, path);
    }
    for (const path of ['/api/watch', '/api/notes', '/api/recirc/settings', '/api/radiator/routine/boost']) {
      assert.equal((await ask(path, 'watch.token', 'POST')).status, 403, path);
    }
  });
});
