import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HomeLights, parseLightCommand, requestsFor, type LightCommand } from '../../src/control/lights.ts';
import { readRooms, type Room } from '../../src/hue/lights.ts';
import { silentLogger } from '../../src/log.ts';
import { FakeHue } from '../support/fake-hue.ts';

const PATH = '/clip/v2/resource';

describe('light commands', () => {
  let hue: FakeHue;
  let config: { host: string; httpPort: number; key: string };
  let lights: HomeLights;

  beforeEach(async () => {
    hue = new FakeHue();
    config = { host: '127.0.0.1', httpPort: await hue.start(), key: hue.key };
    lights = new HomeLights(config, true, silentLogger);
  });
  afterEach(() => hue.stop());

  it('take one target and one thing to do, and nothing else', () => {
    for (const good of [{ light: 'a', on: true }, { light: 'a', brightness: 1 }, { room: 'a', on: false }, { room: 'a', brightness: 100 }, { scene: 'a' }]) {
      assert.deepEqual(parseLightCommand(good), good);
    }
    assert.deepEqual(parseLightCommand({ light: 'a', on: true, metadata: { name: 'x' } }), { light: 'a', on: true }, 'what is not a command is not passed on');
    const bad = [null, 'x', {}, { on: true }, { light: 'a' }, { light: 'a', room: 'b', on: true }, { light: 1, on: true }, { light: 'a', on: 'true' }, { light: 'a', on: true, brightness: 5 }, { scene: 'a', on: true }];
    for (const body of [...bad, ...[0, 101, 50.5, '50', null].map((brightness) => ({ room: 'a', brightness }))]) assert.equal(parseLightCommand(body), null, JSON.stringify(body));
  });

  it('switch a light, a room and a scene with the exact bodies, one PUT each', async () => {
    const sent: [LightCommand, string, object][] = [
      [{ light: 'l2', on: true }, 'light/l2', { on: { on: true } }],
      [{ light: 'l2', on: false }, 'light/l2', { on: { on: false } }],
      [{ light: 'l3', brightness: 25 }, 'light/l3', { on: { on: true }, dimming: { brightness: 25 } }],
      [{ room: 'room-Studio', on: true }, 'grouped_light/group-Studio', { on: { on: true } }],
      [{ scene: 's1' }, 'scene/s1', { recall: { action: 'active' } }],
    ];
    for (const [command, path, body] of sent) {
      assert.equal(await lights.run(command), 'done');
      assert.deepEqual(hue.changes.splice(0), [{ path: `${PATH}/${path}`, body }]);
    }
    assert.deepEqual([hue.lights['l3']!.brightness, hue.lights['l5']!.on, hue.lights['l1']!.brightness], [25, true, 35]);
    assert.deepEqual(new Set(hue.requests.map((r) => r.split(' ')[0])), new Set(['GET', 'PUT']));
  });

  it("change a room's brightness without turning on the lights that are off", async () => {
    await lights.run({ room: 'room-Soggiorno', brightness: 30 });
    assert.deepEqual(hue.changes.map((c) => c.path), [`${PATH}/light/l1`]);
    assert.deepEqual([hue.lights['l1']!.brightness, hue.lights['l2']!.on], [30, false]);
  });

  it('turn on the whole room from its brightness when everything is off, or only looks on without power', async () => {
    await lights.run({ room: 'room-Camera', brightness: 10 });
    hue.lights['l1']!.reachable = false;
    assert.equal(await lights.run({ room: 'room-Soggiorno', brightness: 20 }), 'partly');
    assert.deepEqual(hue.changes.map((c) => c.path), [`${PATH}/grouped_light/group-Camera`, `${PATH}/grouped_light/group-Soggiorno`]);
    assert.deepEqual([hue.lights['l2']!.on, hue.lights['l2']!.brightness], [true, 20]);
  });

  it('send nothing for what the bridge does not list', async () => {
    const unknown: LightCommand[] = [{ light: 'group-Camera', on: true }, { light: '../scene/s1', on: true }, { room: 'Camera', on: true }, { scene: 'l1' }];
    for (const command of unknown) assert.equal(await lights.run(command), 'unknown');
    assert.deepEqual(hue.changes, []);
  });

  it('do not dim what cannot be dimmed', async () => {
    const rooms: Room[] = (await readRooms(config)).map((r) => ({ ...r, lights: r.lights.map((l) => ({ ...l, brightness: null })) }));
    assert.equal(requestsFor({ light: 'l1', brightness: 50 }, rooms), null);
    assert.equal(requestsFor({ room: 'room-Camera', brightness: 50 }, rooms), null);
    assert.equal(requestsFor({ light: 'l1', on: false }, rooms)?.length, 1);
    // The only light on cannot be dimmed: the slider turns the room on, instead of doing nothing.
    const mixed = (await readRooms(config)).map((r) => ({ ...r, lights: r.lights.map((l) => (l.id === 'l1' ? { ...l, brightness: null } : l)) }));
    assert.deepEqual(requestsFor({ room: 'room-Soggiorno', brightness: 50 }, mixed)?.map((c) => c.path), [`${PATH}/grouped_light/group-Soggiorno`]);
  });

  it('never leave the app without HUE_LIGHTS_CONTROL=on, nor end well when the bridge refuses', async () => {
    const shown = new HomeLights(config, false, silentLogger);
    assert.equal((await shown.rooms()).length, 3);
    await assert.rejects(shown.run({ light: 'l1', on: false }), /off/);
    await assert.rejects(new HomeLights({ ...config, key: 'wrong' }, true, silentLogger).run({ light: 'l1', on: false }), /HTTP 403/);
    assert.deepEqual(hue.changes, []);
  });

  it('share one reading between pages asking at once', async () => {
    await Promise.all([lights.rooms(), lights.rooms()]);
    assert.equal(hue.requests.length, 4);
    await lights.rooms();
    assert.equal(hue.requests.length, 8);
  });
});
