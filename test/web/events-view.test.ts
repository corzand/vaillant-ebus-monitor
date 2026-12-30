import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { contextOf, EVENT_KINDS, filterCounts, FILTERS, inFilter } from '../../web/src/events-view.ts';

const H = 3600;
const D = 24 * H;
const NOW = 10_000_000;

describe('Eventi: filters', () => {
  it('puts each kind of event under one filter, and all of them under "Tutti"', () => {
    assert.equal(new Set(EVENT_KINDS).size, EVENT_KINDS.length, 'no kind under two filters');
    assert.ok(inFilter('note', 'notes'));
    assert.ok(inFilter('setting_change', 'settings'));
    assert.ok(inFilter('modulation_test', 'settings'));
    assert.ok(inFilter('radiator_settings', 'settings'));
    assert.ok(inFilter('anomaly', 'anomalies'));
    assert.ok(inFilter('recirc_long', 'anomalies'));
    assert.ok(inFilter('dhw_outlet', 'anomalies'));
    assert.ok(inFilter('bus_down', 'system'));
    assert.ok(inFilter('deploy', 'all'));
    assert.ok(!inFilter('cycle', 'all'), 'cycles have their own list');
    assert.ok(!inFilter('note', 'system'));
    assert.deepEqual(FILTERS.map((f) => f.label), ['Tutti', 'Note', 'Impostazioni', 'Anomalie', 'Sistema']);
  });

  it('counts the events of each filter', () => {
    assert.deepEqual(filterCounts(['note', 'note', 'anomaly', 'deploy', 'cycle']), { all: 4, notes: 2, settings: 0, anomalies: 1, system: 1 });
  });
});

describe('Eventi: context of an event', () => {
  it('opens a setting change on Riscaldamento, 2 days before and after, never past now', () => {
    assert.deepEqual(contextOf({ kind: 'setting_change', ts: NOW - 10 * D, tsEnd: null }, NOW), { hash: '#/riscaldamento', from: NOW - 12 * D, to: NOW - 8 * D });
    assert.equal(contextOf({ kind: 'setting_change', ts: NOW - D, tsEnd: null }, NOW)!.to, NOW);
  });

  it('centres an anomaly or an outage on itself, with at least an hour a side', () => {
    assert.deepEqual(contextOf({ kind: 'anomaly', ts: NOW - D, tsEnd: NOW - D + 600 }, NOW), { hash: '#/riscaldamento', from: NOW - D - H, to: NOW - D + 600 + H });
    assert.deepEqual(contextOf({ kind: 'low_regime', ts: NOW - D, tsEnd: NOW - D + 8 * H }, NOW), { hash: '#/riscaldamento', from: NOW - D - 4 * H, to: NOW - D + 12 * H });
    assert.equal(contextOf({ kind: 'recirc_long', ts: NOW - D, tsEnd: NOW - D + 1800 }, NOW)!.hash, '#/acqua-calda');
    assert.equal(contextOf({ kind: 'bus_down', ts: NOW - D, tsEnd: null }, NOW)!.hash, '#/riscaldamento');
  });

  it('opens a note on the hours around it, and nothing for updates', () => {
    assert.deepEqual(contextOf({ kind: 'note', ts: NOW - D, tsEnd: null }, NOW), { hash: '#/riscaldamento', from: NOW - D - 6 * H, to: NOW - D + 6 * H });
    assert.equal(contextOf({ kind: 'deploy', ts: NOW - D, tsEnd: null }, NOW), null);
    assert.equal(contextOf({ kind: 'clock_set', ts: NOW - D, tsEnd: null }, NOW), null);
  });
});
