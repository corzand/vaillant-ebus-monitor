import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MOVES } from '../../src/tahoma/shutters.ts';
import { describeLast, MOVES as BUTTONS } from '../../web/src/shutters-view.ts';

describe('dashboard: shutters', () => {
  it('has a button for each command the app may send', () => {
    assert.deepEqual(BUTTONS.map((b) => b.move), [...MOVES]);
  });

  it('says the last command and when, never a position', () => {
    const at = (day: number, hour: number, minute: number) => new Date(2027, 0, day, hour, minute).getTime() / 1000;
    assert.equal(describeLast(null, at(2, 9, 0)), 'Nessun comando finora');
    assert.equal(describeLast({ move: 'close', ts: at(2, 7, 5) }, at(2, 9, 0)), 'Ultimo comando: chiudi, alle 07:05');
    assert.equal(describeLast({ move: 'stop', ts: at(1, 23, 50) }, at(2, 0, 10)), 'Ultimo comando: ferma, 1 gennaio alle 23:50');
  });
});
