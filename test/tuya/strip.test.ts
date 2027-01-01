import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../src/store/db.ts';
import { decodeFrame35, encodeFrame35, openBody35, outletSwitchBody, REFRESH_BODY, type Outlet } from '../../src/tuya/protocol35.ts';
import { DHW_DEVICE, PlugReader, plugRows, RECIRC_DEVICE } from '../../src/tuya/reader.ts';
import { outletReading, parseStrip, PowerStrip, type StripConfig } from '../../src/tuya/strip.ts';
import { FakeStrip } from '../support/fake-strip.ts';

const KEY = Buffer.from('0123456789abcdef');

describe('Tuya 3.5 protocol', () => {
  it('opens its own frames, one at a time, and keeps an incomplete one', () => {
    const a = encodeFrame35(KEY, 7, 0x10, Buffer.from('{}'));
    const b = encodeFrame35(KEY, 8, 0x12, REFRESH_BODY);
    const first = decodeFrame35(KEY, Buffer.concat([a, b.subarray(0, 25)]))!;
    assert.deepEqual([first.frame.seq, first.frame.cmd, first.frame.plain.toString()], [7, 0x10, '{}']);
    assert.equal(first.rest.length, 25);
    assert.equal(decodeFrame35(KEY, first.rest), null);
    assert.equal(decodeFrame35(KEY, Buffer.alloc(0)), null);
  });

  it('rejects a frame that was changed, out of step or made with another key', () => {
    const frame = encodeFrame35(KEY, 1, 0x10, Buffer.from('{}'));
    const changed = Buffer.from(frame);
    changed[31] = changed[31]! ^ 0xff;
    assert.throws(() => decodeFrame35(KEY, changed), /bad tag/);
    assert.throws(() => decodeFrame35(Buffer.from('fedcba9876543210'), frame), /bad tag/);
    assert.throws(() => decodeFrame35(KEY, frame.subarray(1)), /bad prefix/);
  });

  it('reads the return code, the header and both shapes of the values', () => {
    const header = Buffer.concat([Buffer.from('3.5'), Buffer.alloc(12)]);
    assert.deepEqual(openBody35(Buffer.from('\0\0\0\0{"dps":{"1":true}}')), { retcode: 0, dps: { '1': true } });
    assert.deepEqual(openBody35(Buffer.concat([Buffer.alloc(4), header, Buffer.from('{"protocol":4,"data":{"dps":{"19":4367}}}')])), { retcode: 0, dps: { '19': 4367 } });
    assert.deepEqual(openBody35(Buffer.from([0, 0, 0, 1])), { retcode: 1, dps: null });
    assert.deepEqual(openBody35(Buffer.alloc(0)), { retcode: null, dps: null });
  });

  it('names only current, power and voltage in a refresh', () => {
    assert.deepEqual(JSON.parse(REFRESH_BODY.toString()), { dpId: [18, 19, 20] });
  });

  it('switches one outlet and names nothing else', () => {
    for (const outlet of [1, 2, 3] as const) {
      const body = outletSwitchBody(outlet, false, 1_798_552_000);
      assert.equal(body.subarray(0, 3).toString(), '3.5');
      assert.deepEqual(JSON.parse(body.subarray(15).toString()), { protocol: 5, t: 1_798_552_000, data: { dps: { [outlet]: false } } });
    }
    for (const bad of [0, 4, 9, 38, '2', null]) assert.throws(() => outletSwitchBody(bad as unknown as Outlet, true, 0), /no outlet/);
    for (const bad of [1, 'true', null, undefined]) assert.throws(() => outletSwitchBody(2, bad as unknown as boolean, 0), /true or false/);
  });
});

describe('the devices on a strip', () => {
  const config = { dhwOutlet: 1, recircOutlet: 2, recircW: 7.5 } as const;
  const status = (powerW: number, one: boolean, two: boolean) => ({ outlets: { 1: one, 2: two, 3: false }, powerW, voltageV: 229, fault: 0 });

  it('gives the pump its own power while its outlet is on, and the rest to the water heater', () => {
    assert.deepEqual(outletReading(status(437.2, true, true), 'recirc', config), { powerW: 7.5, voltageV: 229, currentA: null, on: true });
    assert.deepEqual(outletReading(status(437.2, true, true), 'dhw', config), { powerW: 429.7, voltageV: 229, currentA: null, on: true });
    assert.equal(outletReading(status(2.1, true, false), 'recirc', config).powerW, 0);
    assert.equal(outletReading(status(2.1, true, false), 'dhw', config).powerW, 2.1);
  });

  it('never goes below zero, nor gives power to a water heater that is switched off', () => {
    assert.equal(outletReading(status(6.9, true, true), 'dhw', config).powerW, 0);
    assert.deepEqual(outletReading(status(12, false, true), 'dhw', config), { powerW: 0, voltageV: 229, currentA: null, on: false });
  });

  it('needs the three switches, the power and the voltage', () => {
    assert.deepEqual(parseStrip({ '1': true, '2': true, '3': false, '19': 4372, '20': 2290 }), { outlets: { 1: true, 2: true, 3: false }, powerW: 437.2, voltageV: 229, fault: 0 });
    assert.equal(parseStrip({ '1': true, '2': true, '3': false, '19': 4372, '20': 2290, '26': 4 })?.fault, 4);
    assert.equal(parseStrip({ '1': true, '2': true, '19': 4372, '20': 2290 }), null);
    assert.equal(parseStrip({ '1': true, '2': true, '3': false, '20': 2290 }), null);
  });
});

describe('PowerStrip against a fake strip', () => {
  let fake: FakeStrip;
  let config: StripConfig;
  const switched = () => fake.requests.filter((r) => r.cmd === 0x0d).map((r) => (r.json as { data: { dps: unknown } }).data.dps);

  beforeEach(async () => {
    fake = new FakeStrip();
    config = { host: '127.0.0.1', port: await fake.start(), localKey: fake.key.toString(), timeoutMs: 1000, dhwOutlet: 1, recircOutlet: 2, recircW: 7.5 };
  });
  afterEach(() => fake.stop());

  it('answers the power measured now, not the one the strip remembers', async () => {
    fake.reported = { '18': 2158, '19': 4774, '20': 2295 };
    assert.deepEqual(await new PowerStrip(config).status(), { outlets: { 1: true, 2: false, 3: false }, powerW: 437.2, voltageV: 229, fault: 0 });
    assert.deepEqual(fake.requests, [{ cmd: 0x10, json: {} }, { cmd: 0x12, json: { dpId: [18, 19, 20] } }]);
  });

  it('answers also when nothing has changed since the last report', async () => {
    fake.reported = { ...fake.live };
    assert.equal((await new PowerStrip(config).status()).powerW, 437.2);
  });

  it('reads once for the two devices, and a command waits for the reading under way', async () => {
    const strip = new PowerStrip(config);
    const [dhw, recirc] = await Promise.all([strip.meter('dhw')!.read(), strip.meter('recirc')!.read()]);
    assert.deepEqual([dhw.powerW, recirc.powerW], [437.2, 0]);
    assert.equal(fake.requests.length, 2, 'one state, one refresh');
    fake.requests.length = 0;
    await Promise.all([strip.status(), strip.switchPump(true)]);
    assert.deepEqual(fake.requests.map((r) => r.cmd), [0x10, 0x12, 0x0d]);
  });

  it('switches the outlet of the pump and only that, whether the strip reports the state or only acknowledges', async () => {
    const strip = new PowerStrip(config);
    assert.equal(await strip.switchPump(true), true);
    fake.reportsSwitch = false;
    assert.equal(await strip.switchPump(false), false);
    assert.deepEqual(switched(), [{ '2': true }, { '2': false }]);
    assert.deepEqual(fake.switches, { '1': true, '2': false, '3': false });
  });

  it('refuses to switch without an outlet for the pump, or with the water heater on it', async () => {
    const { recircOutlet: _outlet, ...noPump } = config;
    await assert.rejects(new PowerStrip(noPump).switchPump(false), /no outlet set/);
    assert.equal(new PowerStrip(noPump).meter('recirc'), undefined);
    assert.throws(() => new PowerStrip({ ...config, recircOutlet: 1 }), /different outlets/);
    assert.deepEqual(switched(), []);
  });

  it('switches the outlet of the water heater on, and has no way to switch it off', async () => {
    fake.switches['1'] = false;
    const strip = new PowerStrip(config);
    assert.deepEqual(await strip.waterHeaterState(), { on: false, fault: 0 });
    assert.equal(await strip.turnOnWaterHeater(), true);
    assert.deepEqual(await strip.waterHeaterState(), { on: true, fault: 0 });
    // Whatever a caller passes, the command says "on" and names outlet 1 alone.
    await (strip.turnOnWaterHeater as (now?: unknown) => Promise<boolean>).call(strip, false);
    assert.deepEqual(switched(), [{ '1': true }, { '1': true }]);
    const { dhwOutlet: _outlet, ...noHeater } = config;
    await assert.rejects(new PowerStrip(noHeater).turnOnWaterHeater(), /no outlet set for the water heater/);
  });

  it('reads the "away" switch with every reading, and switches it with commands that name no other outlet', async () => {
    fake.switches['3'] = true;
    assert.equal(new PowerStrip(config).awayOn(), null);
    const strip = new PowerStrip({ ...config, awayOutlet: 3 });
    assert.equal(strip.awayOn(), null, 'before the first reading');
    await strip.meter('dhw')!.read();
    assert.equal(strip.awayOn(), true);
    assert.equal(fake.requests.length, 2, 'nothing more is asked');
    // Whatever a caller passes, the command says "off" and names outlet 3 alone.
    assert.equal(await (strip.turnOffAway as (now?: unknown) => Promise<boolean>).call(strip, true), false);
    assert.equal(strip.awayOn(), false, 'known without another reading');
    assert.equal(await (strip.turnOnAway as (now?: unknown) => Promise<boolean>).call(strip, false), true);
    assert.equal(strip.awayOn(), true);
    assert.deepEqual(switched(), [{ '3': false }, { '3': true }]);
    await assert.rejects(new PowerStrip(config).turnOffAway(), /no outlet set for the "away" switch/);
    await assert.rejects(new PowerStrip(config).turnOnAway(), /no outlet set for the "away" switch/);
    for (const taken of [1, 2] as const) assert.throws(() => new PowerStrip({ ...config, awayOutlet: taken }), /outlet of its own/);
  });

  it('says why a reading failed: refused, closed, silent, wrong key', async () => {
    fake.mode = 'refuse';
    await assert.rejects(new PowerStrip(config).status(), /refused \(code 1\)/);
    fake.mode = 'close';
    await assert.rejects(new PowerStrip(config).status(), /power strip 127\.0\.0\.1: /);
    fake.mode = 'silent';
    await assert.rejects(new PowerStrip({ ...config, timeoutMs: 60 }).status(), /no answer in 60 ms/);
    fake.mode = 'answer';
    await assert.rejects(new PowerStrip({ ...config, localKey: 'fedcba9876543210' }).status(), /power strip/);
    await assert.rejects(new PowerStrip({ ...config, localKey: 'short' }).status(), /16 characters/);
  });

  it('goes on after a failure', async () => {
    const strip = new PowerStrip(config);
    fake.mode = 'close';
    await assert.rejects(strip.status());
    fake.mode = 'answer';
    assert.equal((await strip.status()).powerW, 437.2);
  });

  it('stores a row per device, as with two plugs', async () => {
    const db = openDb(':memory:');
    const strip = new PowerStrip(config);
    fake.switches['2'] = true;
    const readers = [new PlugReader(db, DHW_DEVICE, strip.meter('dhw')!, () => {}), new PlugReader(db, RECIRC_DEVICE, strip.meter('recirc')!, () => {})];
    await Promise.all(readers.map((r) => r.tick(1_798_552_020)));
    const powers = [DHW_DEVICE, RECIRC_DEVICE].map((d) => plugRows(db, d, 1_798_552_000, 1_798_552_100).map((r) => r.powerW));
    assert.deepEqual(powers, [[429.7], [7.5]]);
    db.close();
  });
});
