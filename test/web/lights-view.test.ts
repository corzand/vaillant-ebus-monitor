import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, describeRoom, level, lit, slideTo, splitScenes, targetOf, type Light, type Room, type Scene } from '../../web/src/lights-view.ts';

const light = (id: string, on: boolean, brightness: number | null = 50, reachable = true): Light => ({ id, name: id, on, brightness, reachable });
const scene = (name: string, lastUsed: string | null = null, active = false): Scene => ({ id: name, name, active, lastUsed });
const room = (lights: Light[], scenes: Scene[] = []): Room => ({ id: 'r', name: 'Stanza', group: 'g', lights, scenes });

describe('dashboard: lights', () => {
  it('says how many lights are on, and which have no power', () => {
    const says = (...lights: Light[]) => describeRoom(room(lights));
    assert.equal(says(light('a', true)), 'Accesa');
    assert.equal(says(light('a', false)), 'Spenta');
    assert.equal(says(light('a', true, 50, false)), 'Senza corrente');
    assert.equal(says(light('a', false), light('b', false)), 'Tutte spente');
    assert.equal(says(light('a', true), light('b', true)), 'Tutte accese');
    assert.equal(says(light('a', true), light('b', false), light('c', false)), '1 accesa su 3');
    assert.equal(says(light('a', true), light('b', true), light('c', true, 50, false)), '2 accese su 3, 1 senza corrente');
    assert.equal(says(light('a', true, 50, false), light('b', true, 50, false)), 'Tutte senza corrente');
  });

  it('puts the slider at the average of the lights that are on, or where they come back on', () => {
    const at = (...lights: Light[]) => [level(lights), lit(lights)];
    assert.deepEqual(at(light('a', true, 20), light('b', true, 61), light('c', false, 100)), [41, true]);
    assert.deepEqual(at(light('a', false, 80), light('b', true, 60, false)), [70, false], 'off, or without power');
    assert.deepEqual(at(light('a', true, null), light('b', false, 30)), [30, false], 'the one on has no brightness');
    assert.deepEqual(at(light('a', true, null)), [null, false]);
  });

  it('goes from 1 to 100, and never turns a light off', () => {
    assert.deepEqual(slideTo({ room: 'r' }, 0), { room: 'r', brightness: 1 });
    assert.deepEqual(slideTo({ light: 'a' }, 1), { light: 'a', brightness: 1 });
    assert.deepEqual(slideTo({ light: 'a' }, 100), { light: 'a', brightness: 100 });
  });

  it('shows a command at once, as the server carries it out', () => {
    const before = [room([light('a', true, 20), light('b', false, 90), light('c', true, 20, false)], [scene('Relax', null, true), scene('Lettura')]), { ...room([light('z', true)]), id: 'other' }];
    const after = (c: Parameters<typeof applyCommand>[1]) => applyCommand(before, c)[0]!.lights.map((l) => [l.on, l.brightness]);
    assert.deepEqual(after({ light: 'b', on: true }), [[true, 20], [true, 90], [true, 20]]);
    assert.deepEqual(after({ room: 'r', on: false }), [[false, 20], [false, 90], [true, 20]], 'no power: as it was');
    assert.deepEqual(after({ room: 'r', brightness: 70 }), [[true, 70], [false, 90], [true, 20]], 'the light that is off stays off');
    assert.deepEqual(applyCommand([room([light('a', false), light('b', false)])], { room: 'r', brightness: 70 })[0]!.lights.map((l) => [l.on, l.brightness]), [[true, 70], [true, 70]]);
    assert.deepEqual(applyCommand([room([light('a', true, null), light('b', false)])], { room: 'r', brightness: 70 })[0]!.lights.map((l) => [l.on, l.brightness]), [[true, null], [true, 70]]);
    assert.deepEqual(applyCommand(before, { light: 'a', on: false })[0]!.scenes.map((s) => s.active), [false, false], 'the scene is no longer what is on');
    assert.deepEqual(applyCommand(before, { scene: 'Lettura' })[0]!.scenes.map((s) => s.active), [false, true]);
    assert.equal(applyCommand(before, { room: 'r', on: false })[1], before[1], 'the other rooms are not touched');
  });

  it('replaces a command still waiting only with one to the same target', () => {
    assert.equal(targetOf({ light: 'a', on: true }), targetOf({ light: 'a', brightness: 5 }));
    assert.notEqual(targetOf({ light: 'a', on: true }), targetOf({ room: 'a', on: true }));
  });

  it('puts the scenes used last first and folds the rest, never the active one', () => {
    const scenes = [scene('B'), scene('A'), scene('Vecchia', '2026-01-10T18:00:00Z'), scene('Nuova', '2026-01-12T20:00:00Z'), scene('D'), scene('C')];
    const names = (s: Scene[]) => s.map((x) => x.name);
    const { first, others } = splitScenes(scenes);
    assert.deepEqual([names(first), names(others)], [['Nuova', 'Vecchia', 'A', 'B'], ['C', 'D']]);
    const withActive = splitScenes(scenes.map((s) => ({ ...s, active: s.name === 'D' })));
    assert.deepEqual([names(withActive.first), names(withActive.others)], [['Nuova', 'Vecchia', 'A', 'B', 'D'], ['C']]);
    assert.equal(splitScenes(scenes.slice(0, 5)).others.length, 0);
  });
});
