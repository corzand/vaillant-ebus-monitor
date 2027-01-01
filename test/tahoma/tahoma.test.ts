import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger } from '../../src/log.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { checkBox, tahomaCall, TahomaError, type TahomaConfig } from '../../src/tahoma/client.ts';
import { readShutters } from '../../src/tahoma/shutters.ts';
import { SILENT_SEC, TahomaWatch } from '../../src/tahoma/watch.ts';
import { FakeTahoma } from '../support/fake-tahoma.ts';

const T0 = 1_798_800_000;
const kindOf = (work: Promise<unknown>): Promise<string> => work.then(() => 'ok', (e: unknown) => (e instanceof TahomaError ? e.kind : 'other'));

describe('TaHoma', () => {
  let box: FakeTahoma;
  let config: TahomaConfig;

  beforeEach(async () => {
    box = new FakeTahoma();
    config = { host: '127.0.0.1', httpPort: await box.start(), token: box.token };
  });
  afterEach(() => box.stop());

  it('lists only the RTS shutters: no awning, no device that reports its position, none removed', async () => {
    const shutters = await readShutters(config);
    assert.deepEqual(shutters.map((s) => [s.id, s.name]), [['102', 'finestra camera'], ['103', 'finestra studio'], ['101', 'portafinestra soggiorno']]);
    assert.equal(shutters[0]!.url, 'rts://0000-0000-0000/102');
    assert.deepEqual(box.requests, ['GET /setup/devices']);
  });

  it('tells a token no longer good from an error and from no answer', async () => {
    assert.equal(await kindOf(readShutters({ ...config, token: 'old' })), 'token');
    assert.equal(await kindOf(tahomaCall(config, 'GET', '/nothing')), 'refused');
    await box.stop();
    assert.equal(await kindOf(readShutters(config)), 'offline');
  });

  it('gives the token only to a box of the maker', () => {
    const named = (subjectaltname: string) => checkBox({ subjectaltname });
    assert.equal(named('DNS:0000-0000-0000.local, DNS:gateway-0000-0000-0000.local, DNS:gateway-0000-0000-0000.dyn.example.com'), undefined);
    for (const other of ['', 'DNS:example.com', 'DNS:gateway-0000-0000-0000.local.example.com', 'DNS:evil-gateway-0000-0000-0000.local']) assert.ok(named(other), other);
    const ca = new X509Certificate(readFileSync(new URL('../../src/tahoma/overkiz-root-ca.pem', import.meta.url)));
    assert.match(ca.subject, /CN=Overkiz Root CA/);
    assert.ok(ca.ca && ca.checkIssued(ca));
  });

  describe('silence', () => {
    let db: Db;
    let mails: { subject: string; text: string }[];
    const watch = () => new TahomaWatch(db, config, { send: async (subject, text) => void mails.push({ subject, text }) }, silentLogger);

    beforeEach(() => {
      db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-tahoma-')), 't.db'));
      mails = [];
    });

    it('says nothing while the box answers, nor for a short silence', async () => {
      await watch().check(T0);
      box.broken = 503;
      await watch().check(T0 + 900);
      await watch().check(T0 + 1800);
      box.broken = null;
      await watch().check(T0 + 2700);
      assert.deepEqual(mails, []);
    });

    it('writes once when the silence lasts, also across a restart, and once when it ends', async () => {
      box.broken = 401;
      for (let t = 0; t <= 4 * SILENT_SEC; t += 900) await watch().check(T0 + t);
      assert.deepEqual(mails.map((m) => m.subject), ['il TaHoma non risponde']);
      assert.match(mails[0]!.text, /genera un token nuovo/);
      box.broken = null;
      for (const t of [0, 900]) await watch().check(T0 + 5 * SILENT_SEC + t);
      assert.deepEqual(mails.map((m) => m.subject), ['il TaHoma non risponde', 'il TaHoma risponde di nuovo']);
      assert.ok(box.requests.every((r) => r === 'GET /setup/gateways'));
    });
  });
});
