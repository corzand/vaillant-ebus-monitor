import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { motionServiceId, motionsIn } from '../../src/hue/motion.ts';
import { motions, pipeTemps, probeTemperature, runRecircRetention, storeMotion, storePipeTemp } from '../../src/recirc/store.ts';
import { openDb } from '../../src/store/db.ts';

const T0 = 1_797_436_800;

describe('recirculation readings', () => {
  it('keeps the changes of the probe, and a repeated value once a quarter of an hour', () => {
    const db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-recirc-')), 'r.db'));
    assert.equal(storePipeTemp(db, T0, 30), true);
    assert.equal(storePipeTemp(db, T0 + 5, 30), false);
    assert.equal(storePipeTemp(db, T0 + 10, 30.2), true);
    assert.equal(storePipeTemp(db, T0 + 10 + 900, 30.2), true);
    assert.deepEqual(pipeTemps(db, T0, T0 + 2000).map((r) => r.temp), [30, 30.2, 30.2]);
    storeMotion(db, T0 + 3);
    storeMotion(db, T0 + 3);
    assert.deepEqual(motions(db, T0, T0 + 10), [T0 + 3]);
    assert.equal(runRecircRetention(db, T0 + 400 * 86_400, 395), 4);
  });

  it('reads the temperature of a Zigbee2MQTT message, nothing else', () => {
    assert.equal(probeTemperature(Buffer.from('{"battery":100,"temperature":35.3,"linkquality":120}')), 35.3);
    assert.equal(probeTemperature(Buffer.from('{"battery":100}')), null);
    assert.equal(probeTemperature(Buffer.from('{"temperature":"35"}')), null);
    assert.equal(probeTemperature(Buffer.from('not json')), null);
  });
});

describe('Hue motion', () => {
  const devices = [
    { id: 'd1', type: 'device', metadata: { name: 'Hue motion sensor 1' }, services: [{ rid: 'm1', rtype: 'motion' }, { rid: 't1', rtype: 'temperature' }] },
    { id: 'd2', type: 'device', metadata: { name: 'Lampada' }, services: [{ rid: 'l1', rtype: 'light' }] },
  ];
  const motionList = [{ id: 'm1', type: 'motion', owner: { rid: 'd1' } }];

  it('finds the motion service by the sensor name, or the only one', () => {
    assert.equal(motionServiceId(devices, motionList, 'Hue motion sensor 1'), 'm1');
    assert.equal(motionServiceId(devices, motionList), 'm1');
    assert.throws(() => motionServiceId(devices, motionList, 'Bagno'), /no device named/);
    assert.throws(() => motionServiceId(devices, motionList, 'Lampada'), /no motion sensor/);
    assert.throws(() => motionServiceId(devices, [...motionList, { id: 'm2', type: 'motion' }]), /HUE_MOTION_SENSOR/);
  });

  it('sees motion only when the sensor reports it, in both API shapes', () => {
    const ev = (motion: boolean, id = 'm1', report = true) => [
      { type: 'update', data: [{ id, type: 'motion', motion: report ? { motion_report: { changed: 'x', motion } } : { motion } }] },
    ];
    assert.equal(motionsIn(ev(true), 'm1'), true);
    assert.equal(motionsIn(ev(true, 'm1', false), 'm1'), true);
    assert.equal(motionsIn(ev(false), 'm1'), false);
    assert.equal(motionsIn(ev(true, 'other'), 'm1'), false);
    assert.equal(motionsIn([{ type: 'update', data: [{ id: 't1', type: 'temperature' }] }], 'm1'), false);
    assert.equal(motionsIn('nonsense', 'm1'), false);
  });
});

describe('recirculation settings', () => {
  it('reads the probe topic, the broker and the Hue bridge, all optional', async () => {
    const { loadConfig } = await import('../../src/config.ts');
    assert.equal(loadConfig({}).recirc, undefined);
    assert.deepEqual(loadConfig({ RECIRC_PROBE_TOPIC: 'zigbee2mqtt/pipe', MQTT_URL: '' }).recirc, { mqttUrl: 'mqtt://mosquitto:1883', probeTopic: 'zigbee2mqtt/pipe' });
    assert.deepEqual(loadConfig({ RECIRC_PROBE_TOPIC: 't', HUE_BRIDGE: '10.0.0.2', HUE_KEY: 'k', HUE_MOTION_SENSOR: '' }).recirc?.hue, { host: '10.0.0.2', key: 'k' });
    assert.throws(() => loadConfig({ RECIRC_PROBE_TOPIC: 't', HUE_BRIDGE: '10.0.0.2' }), /go together/);
  });
});
