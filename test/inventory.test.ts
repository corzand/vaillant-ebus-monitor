import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Catalog } from '../src/catalog/types.ts';
import { parseInventory, renderInventory } from '../src/inventory.ts';

/** Shape of the real `/data` answer of ebusd 26.1 on the Pi (12 Nov 2026), plus a heat pump message. */
const BODY = {
  Broadcast: {
    messages: {
      Datetime: { name: 'Datetime', passive: true, write: false, lastup: 0 },
      Outsidetemp: { name: 'Outsidetemp', passive: true, write: false, lastup: 1794520800, fields: { temp2: { value: 9.5, unit: '°C' } } },
    },
  },
  hmu: {
    messages: {
      Status01: { name: 'Status01', passive: false, write: false, lastup: 1794520860, fields: { temp1: { value: 25.5, unit: '°C' }, temp1_1: { value: 21 } } },
      SetMode: { name: 'SetMode', passive: false, write: true, lastup: 0 },
    },
  },
  global: { version: '26.1.26.1', signal: true, masters: 3, messages: 120 },
};

const CATALOG: Catalog = {
  flowTemp: { group: 'process', label: 'Mandata attuale', unit: '°C', source: { circuit: 'hmu', message: 'Status01', field: 'temp1' }, verified: false },
  returnTemp: { group: 'process', label: 'Ritorno', unit: '°C', source: { circuit: 'hmu', message: 'ReturnTemp' }, verified: false },
};

describe('parseInventory', () => {
  it('flattens circuits and messages, skipping the global section', () => {
    const list = parseInventory(BODY);
    assert.deepEqual(list.map((m) => `${m.circuit}/${m.name}`), ['Broadcast/Datetime', 'Broadcast/Outsidetemp', 'hmu/SetMode', 'hmu/Status01']);
    const status = list.find((m) => m.name === 'Status01')!;
    assert.deepEqual(status.fields, [{ name: 'temp1', value: 25.5, unit: '°C' }, { name: 'temp1_1', value: 21 }]);
    assert.equal(list.find((m) => m.name === 'SetMode')!.writable, true);
    assert.equal(list.find((m) => m.name === 'Datetime')!.passive, true);
  });

  it('tolerates empty or odd answers', () => {
    assert.deepEqual(parseInventory(null), []);
    assert.deepEqual(parseInventory({ global: {} }), []);
  });
});

describe('renderInventory', () => {
  const md = renderInventory(parseInventory(BODY), CATALOG, BODY.global, new Date('2026-11-13T07:00:00Z'));

  it('checks each catalog entry against what ebusd knows', () => {
    assert.match(md, /\| flowTemp \(Mandata attuale\) \| hmu\/Status01\.temp1 \| sì \| 25\.5 °C \|/);
    assert.match(md, /\| returnTemp \(Ritorno\) \| hmu\/ReturnTemp \| \*\*no\*\* \|/);
  });

  it('lists messages per circuit, marking spontaneous and writable ones', () => {
    assert.match(md, /### hmu \(2\)/);
    assert.match(md, /\| Outsidetemp \| sì \|  \| .* \| temp2=9\.5 °C \|/);
    assert.match(md, /\| SetMode \|  \| sì \| mai \| — \|/);
  });
});
