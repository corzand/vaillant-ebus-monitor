import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NO_ROOM, readRooms, roomsOf } from '../../src/hue/lights.ts';
import { FakeHue } from '../support/fake-hue.ts';

describe('lights of the Hue bridge', () => {
  let hue: FakeHue;
  let config: { host: string; httpPort: number; key: string };

  beforeEach(async () => {
    hue = new FakeHue();
    config = { host: '127.0.0.1', httpPort: await hue.start(), key: hue.key };
  });
  afterEach(() => hue.stop());

  it('are read room by room with their scenes, only with GETs', async () => {
    const rooms = await readRooms(config);
    assert.deepEqual(rooms.map((r) => [r.name, r.group, r.lights.map((l) => l.name)]), [
      ['Camera', 'group-Camera', ['Comodino 1', 'Comodino 2']],
      ['Soggiorno', 'group-Soggiorno', ['Lampada', 'Piantana']],
      ['Studio', 'group-Studio', ['Lampadario']],
    ]);
    assert.deepEqual(rooms[1]!.lights[0], { id: 'l1', name: 'Lampada', on: true, brightness: 60, reachable: true });
    assert.deepEqual(rooms[0]!.scenes, [{ id: 's6', name: 'Luce notturna', active: false, lastUsed: null }]);
    assert.equal(rooms[1]!.scenes.find((s) => s.name === 'Relax')!.lastUsed, '2026-01-10T18:00:00.000Z');
    assert.deepEqual(hue.requests.toSorted(), ['light', 'room', 'scene', 'zigbee_connectivity'].map((t) => `GET /clip/v2/resource/${t}`));
  });

  it('say when a light has no power', async () => {
    hue.lights['l1']!.reachable = false;
    const lamp = (await readRooms(config))[1]!.lights[0]!;
    assert.deepEqual([lamp.on, lamp.reachable], [true, false], 'the bridge keeps its last state');
  });

  it('fail when the bridge refuses', async () => {
    await assert.rejects(readRooms({ ...config, key: 'wrong' }), /HTTP 403/);
  });

  it('keep a light in no room, one that cannot be dimmed and a scene just recalled', () => {
    const rooms = roomsOf({
      rooms: [
        { id: 'r', type: 'room', metadata: { name: 'Cucina' }, children: [{ rid: 'd1', rtype: 'device' }] },
        { id: 'empty', type: 'room', metadata: { name: 'Vuota' }, children: [] },
      ],
      lights: [
        { id: 'a', type: 'light', owner: { rid: 'd1' }, metadata: { name: 'Presa' }, on: { on: true } },
        { id: 'b', type: 'light', owner: { rid: 'd2' }, metadata: { name: 'Sfusa' }, on: { on: false }, dimming: { brightness: 0.4 } },
      ],
      scenes: [
        { id: 's', type: 'scene', group: { rid: 'r' }, metadata: { name: 'Cena' }, status: { active: 'dynamic_palette' } },
        { id: 'z', type: 'scene', group: { rid: 'a-zone' }, metadata: { name: 'Di una zona' } },
      ],
      connectivity: [],
    });
    assert.deepEqual(rooms, [
      { id: 'r', name: 'Cucina', group: null, lights: [{ id: 'a', name: 'Presa', on: true, brightness: null, reachable: true }], scenes: [{ id: 's', name: 'Cena', active: true, lastUsed: null }] },
      { id: NO_ROOM, name: 'Altre luci', group: null, lights: [{ id: 'b', name: 'Sfusa', on: false, brightness: 1, reachable: true }], scenes: [] },
    ]);
  });
});
