import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_ID, callFrame, handshake, pack, read, unpack } from '../../watch/shared/messages.js';
import { changes, nextLook } from '../../watch/shared/notices.js';

const app = JSON.parse(readFileSync(new URL('../../watch/app.json', import.meta.url), 'utf8'));

describe('watch messages without the library', () => {
  it('opens with a handshake in the name of the app', () => {
    const view = new DataView(handshake());
    assert.deepEqual([view.getUint16(2, true), view.getUint16(4, true), view.getUint32(8, true)], [1, 20, APP_ID]);
    assert.equal(APP_ID, app.app.appId);
    assert.deepEqual(read(handshake()), { port: 0 });
  });

  it('carries a call, accents and all', () => {
    const news = { ask: { id: '1', title: 'È così?', text: '19,5 °C «qui»' }, checkSec: 60 };
    const arrived = read(callFrame(7, 4294967295, { method: 'notice.news', news: pack(news) })) as { call: { method: string; news: string } };
    assert.equal(arrived.call.method, 'notice.news');
    assert.deepEqual(unpack(arrived.call.news), news);
  });

  it('leaves alone what is not for it', () => {
    const call = callFrame(7, 1, { method: 'x' });
    const changed = (at: number, value: number) => {
      const copy = call.slice(0);
      new DataView(copy).setUint8(at, value);
      return copy;
    };
    assert.notEqual(read(call), null);
    assert.equal(read(changed(16 + 24, 2)), null, "an answer to the page's request");
    assert.equal(read(changed(16 + 16, 99)), null, 'one piece of a longer message');
    assert.equal(read(changed(2, 2)), null, 'the phone closing');
    assert.equal(read(changed(16 + 66, 0)), null, 'not JSON');
    for (const length of [0, 15, 40]) assert.equal(read(call.slice(0, length)), null);
  });
});

describe('watch notices', () => {
  const ask = { id: '100', title: 'Siete in casa?', text: '' };
  const say = { id: '200', title: 'Fatto', text: '' };
  const none = { ask: null, say: null, withdraw: false };

  it('shows each question and each outcome once', () => {
    assert.deepEqual(changes({ asked: '', said: '' }, { ask, say }), { ask, say, withdraw: false });
    assert.deepEqual(changes({ asked: '100', said: '200' }, { ask, say }), none);
  });

  it('takes the question away when it is over, not when home says nothing of it', () => {
    assert.deepEqual(changes({ asked: '100', said: '' }, { ask: null }), { ...none, withdraw: true });
    assert.deepEqual(changes({ asked: '100', said: '' }, { say }), { ...none, say });
    assert.deepEqual(changes({ asked: '', said: '' }, { ask: null }), none);
  });

  it('looks at the minute nearest to the one asked for', () => {
    assert.equal(nextLook(0, 60), 30_000);
    assert.equal(nextLook(0, 3600), 3_570_000);
    assert.equal(nextLook(0, undefined), 270_000);
  });

  it('has a file for each answer, declared with the service', () => {
    const { services } = app.targets.home.module['app-service'];
    assert.deepEqual(services, ['app-service/notices', 'app-service/home', 'app-service/out']);
    const source = (file: string) => readFileSync(new URL(`../../watch/${file}.js`, import.meta.url), 'utf8');
    assert.match(source('app-service/home'), /answer\('back_home'\)/);
    assert.match(source('app-service/out'), /answer\('going_out'\)/);
    assert.match(source('app-service/notices'), /'Siamo in casa', file: 'app-service\/home'[\s\S]*'Siamo fuori', file: 'app-service\/out'/);
  });
});
