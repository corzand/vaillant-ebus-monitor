import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AREA_STATES } from '../../src/pyronix/documents.ts';
import { affected, describeArea, describeInputs, describeOutcome, describeReading, leftOut, needsForce, obstacles, question, type AlarmArea, type AlarmInput } from '../../web/src/alarm-view.ts';

const input = (name: string, state: AlarmInput['state']): AlarmInput => ({ id: 1, name, state, omitted: false, areas: [0] });
const area = (id: number, name: string, state: AlarmArea['state'], more: Partial<AlarmArea> = {}): AlarmArea => ({ id, name, state, faults: [], canSet: true, canUnset: true, ...more });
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

  it('asks about the chosen areas that the command would change, and no others', () => {
    const areas = [area(0, 'Casa', 'unset'), area(1, 'Garage', 'notReady'), area(2, 'Studio', 'set'), area(3, 'Cantina', 'alarm'), area(4, 'Orto', 'blocked'), area(5, 'Torre', 'unset', { canSet: false }), area(6, 'Scala', 'set', { canUnset: false })];
    const all = areas.map((a) => a.id);
    assert.equal(question('set', affected('set', areas, all)), 'Inserire Casa e Garage?');
    assert.equal(question('unset', affected('unset', areas, all)), 'Disinserire Studio e Cantina?');
    assert.deepEqual(affected('set', areas, [2]), []);
    assert.deepEqual([needsForce(affected('set', areas, all)), needsForce(affected('set', areas, [0]))], [true, false]);
  });

  it('says what setting anyway would leave out: only of these areas, and not what already is', () => {
    const inputs = [input('Porta', 'closed'), input('Finestra', 'open'), { ...input('Studio', 'open'), areas: [1] }, { ...input('Sala', 'open'), omitted: true }];
    assert.deepEqual(obstacles([area(0, 'Casa', 'notReady')], inputs), ['Finestra']);
    assert.deepEqual(obstacles([area(2, 'Orto', 'notReady', { faults: ['Mains fail'] })], inputs), ['Mains fail']);
  });

  it('never says that a command worked when the panel did not', () => {
    assert.match(describeOutcome('unconfirmed', 'unset'), /può aver avuto effetto/);
    for (const o of ['already', 'notReady', 'blocked'] as const) assert.match(describeOutcome(o, 'set'), /nessun comando inviato/);
    assert.doesNotMatch(describeOutcome('done', 'set'), /^Inserita/, 'it may still be counting down');
  });

  it('never passes an old reading for the present', () => {
    assert.equal(describeReading('live', at(2, 9, 0), at(2, 9, 0)), 'In diretta dalla centrale');
    assert.equal(describeReading('off', null, at(2, 9, 0)), 'Non ancora letto');
    assert.equal(describeReading('off', at(2, 7, 5), at(2, 9, 0)), "Com'era alle 07:05");
    assert.equal(describeReading('connecting', at(1, 23, 50), at(2, 0, 10)), "Collegamento alla centrale… Com'era 1 gennaio alle 23:50");
  });
});
