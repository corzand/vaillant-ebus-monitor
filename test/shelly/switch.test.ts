import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ON_TIMER_SEC, shellyOff, shellyOn } from '../../src/shelly/switch.ts';
import { FakeShelly } from '../support/fake-shelly.ts';

describe('Shelly switch', () => {
  let shelly: FakeShelly;
  let config: { host: string; port: number; timeoutMs: number };
  beforeEach(async () => {
    shelly = new FakeShelly();
    shelly.on = false;
    config = { host: '127.0.0.1', port: await shelly.start(), timeoutMs: 200 };
  });
  afterEach(() => shelly.stop());

  it('switches on with a timer, and off: two addresses and no other', async () => {
    assert.equal(await shellyOn(config), ON_TIMER_SEC);
    assert.deepEqual([shelly.on, shelly.timerSec], [true, 900]);
    await shellyOff(config);
    assert.equal(shelly.on, false);
    assert.deepEqual(shelly.requests, ['GET /relay/0?turn=on&timer=900', 'GET /relay/0?turn=off']);
  });

  it('switches off again a relay that went on without its timer', async () => {
    shelly.hasTimers = false;
    await assert.rejects(shellyOn(config), /without its timer/);
    assert.equal(shelly.on, false);
  });

  it('fails when the relay does not move, does not answer or says no', async () => {
    shelly.obeys = false;
    await assert.rejects(shellyOn(config), /still off/);
    shelly.on = true;
    await assert.rejects(shellyOff(config), /still on/);
    shelly.mode = 'error';
    await assert.rejects(shellyOn(config), /HTTP 500/);
    shelly.mode = 'silent';
    await assert.rejects(shellyOff(config), /no answer in 200 ms/);
  });
});
