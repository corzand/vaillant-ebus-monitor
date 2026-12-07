import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Poller } from '../../src/acquisition/poller.ts';
import { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import type { Catalog } from '../../src/catalog/types.ts';
import { EbusdClient, EbusdError, extractReading } from '../../src/ebusd/client.ts';
import { FakeEbusd } from '../support/fake-ebusd.ts';

const CATALOG: Catalog = {
  flowTemp: { group: 'process', label: 'Mandata', unit: '°C', source: { circuit: 'hmu', message: 'Status01', field: 'flow' }, range: { min: 0, max: 70 }, verified: true },
  returnTemp: { group: 'process', label: 'Ritorno', unit: '°C', source: { circuit: 'hmu', message: 'Status01', field: 'return' }, verified: true },
  outdoorTemp: { group: 'process', label: 'Esterna', unit: '°C', source: { circuit: '700', message: 'OutsideTemp' }, verified: true },
  heatCurve: { group: 'parameter', label: 'Curva', unit: '', source: { circuit: '700', message: 'Hc1HeatCurve' }, verified: true },
};

describe('extractReading', () => {
  it('reads the field values and the bus signal of an ebusd answer', () => {
    const body = {
      hmu: { messages: { Status01: { fields: { flow: { value: 25 }, return: { value: null } } } } },
      global: { signal: true },
    };
    assert.deepEqual(extractReading(body, 'hmu', 'Status01'), { fields: { flow: 25, return: null }, signal: true });
  });

  it('reports a message unknown to ebusd, keeping the signal (real ebusd answer, 12 Nov 2026)', () => {
    const body = { global: { version: '26.1.26.1', signal: false, qq: 49, reconnects: 0, masters: 1, messages: 11, lastup: 0 } };
    assert.throws(
      () => extractReading(body, 'hmu', 'FlowTemp'),
      (e: unknown) => e instanceof EbusdError && e.kind === 'not_found' && e.signal === false,
    );
  });

  it('reports a known message never seen on the bus (no fields yet) as not found', () => {
    const body = { Broadcast: { messages: { Datetime: { name: 'Datetime', passive: true, write: false, lastup: 0 } } }, global: { signal: false } };
    assert.throws(() => extractReading(body, 'Broadcast', 'Datetime'), (e: unknown) => e instanceof EbusdError && e.kind === 'not_found');
  });
});

describe('EbusdClient and Poller against a fake ebusd', () => {
  const fake = new FakeEbusd();
  let url = '';
  const sleeps: number[] = [];
  const poller = () =>
    new Poller(new EbusdClient(url, 200), CATALOG, new TimeKeeper(() => true), {
      retryDelayMs: 15_000,
      sleep: async (ms) => void sleeps.push(ms),
    });

  before(async () => {
    url = await fake.start();
  });
  after(() => fake.stop());
  beforeEach(() => {
    fake.mode = 'ok';
    fake.signal = true;
    fake.requests.length = 0;
    sleeps.length = 0;
    fake.set('hmu', 'Status01', { flow: 25.5, return: 21.0 });
    fake.set('700', 'OutsideTemp', { temp: 9.5 });
    fake.set('700', 'Hc1HeatCurve', { curve: 0.2 });
  });

  it('only issues GET requests, with maxage and an exact name match (ebusd matches substrings otherwise)', async () => {
    await new EbusdClient(url).read('hmu', 'Status01', 50);
    assert.deepEqual(fake.requests, [{ method: 'GET', url: '/data/hmu/Status01?maxage=50&exact' }]);
  });

  it('classifies failures: HTTP error, timeout, unreachable', async () => {
    fake.mode = 'error';
    await assert.rejects(new EbusdClient(url).read('hmu', 'Status01', 0), (e: unknown) => e instanceof EbusdError && e.kind === 'http');
    fake.mode = 'hang';
    await assert.rejects(new EbusdClient(url, 100).read('hmu', 'Status01', 0), (e: unknown) => e instanceof EbusdError && e.kind === 'timeout');
    await assert.rejects(new EbusdClient('http://127.0.0.1:1', 1000).read('hmu', 'Status01', 0), (e: unknown) => e instanceof EbusdError && e.kind === 'network');
  });

  it('reads a group with one request per message, shared by its fields', async () => {
    const round = await poller().readGroup('process', 50);
    assert.deepEqual(round.values, { flowTemp: 25.5, returnTemp: 21, outdoorTemp: 9.5 });
    assert.equal(round.requests, 2);
    assert.equal(round.failedRequests, 0);
    assert.equal(round.signal, true);
    assert.deepEqual(round.problems, []);
  });

  it('keeps reading the other messages when one is unknown, without counting it as a transport failure', async () => {
    fake.remove('700', 'OutsideTemp');
    const round = await poller().readGroup('process', 50);
    assert.equal(round.values['flowTemp'], 25.5);
    assert.equal(round.values['outdoorTemp'], null);
    assert.equal(round.failedRequests, 1);
    assert.equal(round.transportFailures, 0);
    assert.deepEqual(round.problems, [{ key: 'outdoorTemp', problem: 'not_found' }]);
    // ebusd answers an unknown message like a device that did not answer: it is read once more.
    assert.deepEqual([round.retried, round.recovered], [1, 0]);
  });

  it('counts transport failures when ebusd does not answer, without waiting to read again', async () => {
    fake.mode = 'error';
    const round = await poller().readGroup('process', 50);
    assert.equal(round.transportFailures, 2);
    assert.equal(round.signal, null);
    assert.deepEqual(sleeps, []);
    assert.equal(round.retried, 0);
  });

  it('reports the missing bus signal, without waiting to read again', async () => {
    fake.signal = false;
    const round = await poller().readGroup('process', 50);
    assert.equal(round.signal, false);
    assert.equal(round.transportFailures, 0);
    assert.deepEqual(sleeps, []);
  });

  it('reports out-of-range values as unreadable', async () => {
    fake.set('hmu', 'Status01', { flow: 99, return: 21 });
    const round = await poller().readGroup('process', 50);
    assert.equal(round.values['flowTemp'], null);
    assert.equal(round.problems[0]?.problem, 'out_of_range');
  });
});

describe('Poller when the heat pump stops answering for a few seconds', () => {
  // Same order as the real process round: hmu messages interleaved with 700 ones.
  const ROUND: Catalog = {
    flowTemp: { group: 'process', label: 'Mandata', unit: '°C', source: { circuit: 'hmu', message: 'FlowTemp' }, verified: true },
    flowSetpoint: { group: 'process', label: 'Nominale', unit: '°C', source: { circuit: '700', message: 'FlowDesired' }, verified: true },
    electricPower: { group: 'process', label: 'Potenza', unit: 'kW', source: { circuit: 'hmu', message: 'ConsumedPower' }, verified: true },
    thermalPower: { group: 'process', label: 'Resa', unit: 'kW', source: { circuit: 'hmu', message: 'YieldPower' }, verified: true },
    roomTemp: { group: 'process', label: 'Ambiente', unit: '°C', source: { circuit: '700', message: 'RoomTemp' }, verified: true },
  };
  const fake = new FakeEbusd();
  let url = '';
  const sleeps: number[] = [];
  const poller = () =>
    new Poller(new EbusdClient(url, 200), ROUND, new TimeKeeper(() => true), {
      retryDelayMs: 15_000,
      sleep: async (ms) => void sleeps.push(ms),
      now: () => 1_000,
    });
  const asked = () => fake.requests.map((r) => r.url.replace(/^\/data\/|\?.*$/g, ''));

  before(async () => {
    url = await fake.start();
  });
  after(() => fake.stop());
  beforeEach(() => {
    fake.requests.length = 0;
    sleeps.length = 0;
    fake.set('hmu', 'FlowTemp', { value: 24.5 });
    fake.set('700', 'FlowDesired', { value: 22.4 });
    fake.set('hmu', 'ConsumedPower', { value: 0.6 });
    fake.set('hmu', 'YieldPower', { value: 2.9 });
    fake.set('700', 'RoomTemp', { value: 20.5 });
  });

  it('skips the other hmu messages, keeps reading the 700, then reads hmu again after the delay', async () => {
    fake.silence('hmu', 1);
    const round = await poller().readGroup('process', 50);
    assert.deepEqual(asked(), ['hmu/FlowTemp', '700/FlowDesired', '700/RoomTemp', 'hmu/FlowTemp', 'hmu/ConsumedPower', 'hmu/YieldPower']);
    assert.deepEqual(sleeps, [15_000]);
    assert.deepEqual(round.values, { flowTemp: 24.5, flowSetpoint: 22.4, electricPower: 0.6, thermalPower: 2.9, roomTemp: 20.5 });
    assert.deepEqual([round.requests, round.failedRequests, round.retried, round.recovered], [5, 0, 3, 3]);
    assert.deepEqual(round.problems, []);
  });

  it('counts the delay from the first silence, not from the end of the first pass', async () => {
    let clock = 1_000;
    fake.silence('hmu', 1);
    const p = new Poller(new EbusdClient(url, 200), ROUND, new TimeKeeper(() => true), {
      retryDelayMs: 15_000,
      sleep: async (ms) => void sleeps.push(ms),
      now: () => (clock += 2_000),
    });
    await p.readGroup('process', 50);
    // silence noted at 3 000, delay computed at 5 000: 15 000 - 2 000 left.
    assert.deepEqual(sleeps, [13_000]);
  });

  it('asks every hmu message in the second pass even when hmu is silent again, since some come from the cache', async () => {
    // Silent for FlowTemp twice and ConsumedPower once; YieldPower answers (from ebusd's cache, on the real bus).
    fake.silence('hmu', 3);
    const round = await poller().readGroup('process', 50);
    assert.deepEqual(asked(), ['hmu/FlowTemp', '700/FlowDesired', '700/RoomTemp', 'hmu/FlowTemp', 'hmu/ConsumedPower', 'hmu/YieldPower']);
    assert.deepEqual(round.values, { flowTemp: null, flowSetpoint: 22.4, electricPower: null, thermalPower: 2.9, roomTemp: 20.5 });
    assert.deepEqual([round.failedRequests, round.transportFailures, round.retried, round.recovered], [2, 0, 3, 1]);
    assert.deepEqual(
      round.problems.map((p) => `${p.key}:${p.problem}`),
      ['flowTemp:not_found', 'electricPower:not_found'],
    );
  });

  it('reads every message once and never waits when all devices answer', async () => {
    const round = await poller().readGroup('process', 50);
    assert.equal(fake.requests.length, 5);
    assert.deepEqual(sleeps, []);
    assert.deepEqual([round.retried, round.recovered], [0, 0]);
  });
});
