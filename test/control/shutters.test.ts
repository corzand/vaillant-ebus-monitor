import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HomeShutters, parseShutterCommand } from '../../src/control/shutters.ts';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { MOVES } from '../../src/tahoma/shutters.ts';
import type { TahomaConfig } from '../../src/tahoma/client.ts';
import { FakeTahoma } from '../support/fake-tahoma.ts';

const T0 = 1_798_800_000;

describe('shutter commands', () => {
  let dir: string;
  let db: Db;
  let box: FakeTahoma;
  let config: TahomaConfig;
  let shutters: HomeShutters;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pdc-shutters-'));
    db = openDb(join(dir, 's.db'));
    box = new FakeTahoma();
    config = { host: '127.0.0.1', httpPort: await box.start(), token: box.token };
    shutters = new HomeShutters(db, config, true, silentLogger);
  });
  afterEach(async () => {
    await box.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('are three, and nothing else the box could do', () => {
    for (const move of MOVES) assert.deepEqual(parseShutterCommand({ shutter: '101', move }), { shutter: '101', move });
    for (const move of ['my', 'openConfiguration', 'test', 'identify', 'rest', 'up', 'down', '', null, 1]) assert.equal(parseShutterCommand({ shutter: '101', move }), null, String(move));
    for (const body of [null, 'x', {}, { move: 'open' }, { shutter: 101, move: 'open' }, { shutter: '101' }]) assert.equal(parseShutterCommand(body), null);
  });

  it('go to one shutter, without keeping the radio busy for the next one', async () => {
    for (const move of MOVES) assert.deepEqual(await shutters.run({ shutter: '101', move }, T0), { move, ts: T0 });
    assert.deepEqual(box.executions, MOVES.map((name) => ({ label: 'Dashboard', actions: [{ deviceURL: 'rts://0000-0000-0000/101', commands: [{ name, parameters: [0] }] }] })));
  });

  it('arrive in the order they were given, however slow the box is', async () => {
    box.delays.push(40, 40);
    await Promise.all([shutters.run({ shutter: '101', move: 'close' }, T0), shutters.run({ shutter: '101', move: 'stop' }, T0)]);
    assert.deepEqual(box.executions.map((e: any) => e.actions[0].commands[0].name), ['close', 'stop']);
    assert.deepEqual(box.requests, ['GET /setup/devices', 'POST /exec/apply', 'POST /exec/apply'], '"stop" does not wait for a second list');
  });

  it('go on after one that failed, and read the list again when it is old or lacks the shutter', async () => {
    box.broken = 503;
    await assert.rejects(shutters.run({ shutter: '101', move: 'close' }, T0), /503/);
    box.broken = null;
    await shutters.run({ shutter: '101', move: 'stop' }, T0);
    await shutters.run({ shutter: '999', move: 'open' }, T0 + 60);
    await shutters.run({ shutter: '101', move: 'open' }, T0 + 3600);
    assert.equal(box.requests.filter((r) => r === 'GET /setup/devices').length, 4);
    assert.equal(box.executions.length, 2);
  });

  it('never go to an awning, a device that is not RTS, or one the box does not have', async () => {
    for (const shutter of ['104', '105', '106', '201', '202', 'pod/0', '999', '', '../101', 'rts://0000-0000-0000/101']) assert.equal(await shutters.run({ shutter, move: 'open' }, T0), null, shutter);
    assert.deepEqual(box.executions, []);
  });

  it('are remembered, each shutter with its last one, also after a restart', async () => {
    await shutters.run({ shutter: '101', move: 'open' }, T0);
    await shutters.run({ shutter: '102', move: 'close' }, T0 + 60);
    await shutters.run({ shutter: '101', move: 'stop' }, T0 + 120);
    const again = new HomeShutters(db, config, true, silentLogger);
    assert.deepEqual(await again.list(T0), [
      { id: '102', name: 'finestra camera', last: { move: 'close', ts: T0 + 60 } },
      { id: '103', name: 'finestra studio', last: null },
      { id: '101', name: 'portafinestra soggiorno', last: { move: 'stop', ts: T0 + 120 } },
    ]);
  });

  it('never leave the app without TAHOMA_SHUTTERS_CONTROL=on, and one not taken is not remembered', async () => {
    const listed = new HomeShutters(db, config, false, silentLogger);
    assert.equal((await listed.list(T0)).length, 3);
    await assert.rejects(listed.run({ shutter: '101', move: 'open' }, T0), /off/);
    await assert.rejects(new HomeShutters(db, { ...config, token: 'old' }, true, silentLogger).run({ shutter: '101', move: 'open' }, T0), /token/);
    assert.deepEqual(box.executions, []);
    assert.ok((await shutters.list(T0)).every((s) => s.last === null));
  });
});
