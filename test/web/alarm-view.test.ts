import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AREA_STATES } from '../../src/pyronix/documents.ts';
import { describeArea, describeInputs, describeReading, leftOut, type AlarmInput } from '../../web/src/alarm-view.ts';

const input = (name: string, state: AlarmInput['state']): AlarmInput => ({ id: 1, name, state, omitted: false });
const at = (day: number, hour: number, minute: number) => new Date(2027, 0, day, hour, minute).getTime() / 1000;

describe('dashboard: alarm', () => {
  it('has words for each state of an area, and for one it does not know', () => {
    assert.equal(new Set(AREA_STATES.map(describeArea)).size, AREA_STATES.length);
    assert.equal(describeArea(null), 'Stato sconosciuto');
  });

  it('names what is open, and what cannot be trusted to be closed', () => {
    assert.deepEqual(describeInputs([input('Porta', 'closed')]), { text: 'Tutti i sensori a riposo', names: [] });
    assert.deepEqual(describeInputs([input('Porta', 'open'), input('Garage', 'problem'), input('Studio', null), input('Sala', 'closed')]), {
      text: '3 sensori aperti o attivi',
      names: ['Porta', 'Garage (guasto)', 'Studio (stato sconosciuto)'],
    });
  });

  it('names what was left out, which does not guard', () => {
    assert.deepEqual(leftOut([input('Porta', 'closed'), { ...input('Studio', 'closed'), omitted: true }]), ['Studio']);
  });

  it('never passes an old reading for the present', () => {
    assert.equal(describeReading('live', at(2, 9, 0), at(2, 9, 0)), 'In diretta dalla centrale');
    assert.equal(describeReading('off', null, at(2, 9, 0)), 'Non ancora letto');
    assert.equal(describeReading('off', at(2, 7, 5), at(2, 9, 0)), "Com'era alle 07:05");
    assert.equal(describeReading('connecting', at(1, 23, 50), at(2, 0, 10)), "Collegamento alla centrale… Com'era 1 gennaio alle 23:50");
  });
});
