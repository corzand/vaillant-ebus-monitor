import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mapValue } from '../../src/acquisition/mapping.ts';
import type { MetricDef } from '../../src/catalog/types.ts';

const def = (extra: Partial<MetricDef> = {}): MetricDef => ({
  group: 'process',
  label: 'test',
  unit: '°C',
  source: { circuit: 'hmu', message: 'Test' },
  verified: true,
  ...extra,
});

describe('mapValue', () => {
  it('takes the first field when none is specified', () => {
    assert.deepEqual(mapValue({ tempv: 24.5, other: 1 }, def()), { value: 24.5, raw: 24.5 });
  });

  it('takes the specified field', () => {
    assert.equal(mapValue({ a: 1, b: 2 }, def({ source: { circuit: 'hmu', message: 'Test', field: 'b' } })).value, 2);
  });

  it('reports a missing field', () => {
    const r = mapValue({ a: 1 }, def({ source: { circuit: 'hmu', message: 'Test', field: 'b' } }));
    assert.equal(r.value, null);
    assert.equal(r.problem, 'missing_field');
  });

  it('rounds a scaled value when asked (ebusd prints 0.06 for 1/16)', () => {
    assert.equal(mapValue({ p: 0.06 }, def({ scale: 16, decimals: 0 })).value, 1);
    assert.equal(mapValue({ p: 1.62 }, def({ scale: 16, decimals: 0 })).value, 26);
  });

  it('applies the scale (W → kW)', () => {
    assert.equal(mapValue({ p: 300 }, def({ scale: 0.001 })).value, 0.3);
  });

  it('discards values outside the plausible range', () => {
    const r = mapValue({ t: -50 }, def({ range: { min: -30, max: 50 } }));
    assert.equal(r.value, null);
    assert.equal(r.problem, 'out_of_range');
    assert.equal(r.raw, -50);
  });

  it('accepts values on the range limits', () => {
    assert.equal(mapValue({ t: 70 }, def({ range: { min: 0, max: 70 } })).value, 70);
  });

  it('maps textual states to their code', () => {
    assert.equal(mapValue({ s: 'on' }, def({ states: { off: 0, on: 1 } })).value, 1);
  });

  it('reports unknown states', () => {
    const r = mapValue({ s: 'standby' }, def({ states: { off: 0, on: 1 } }));
    assert.equal(r.value, null);
    assert.equal(r.problem, 'unmapped_state');
  });

  it('parses numeric strings and rejects other text', () => {
    assert.equal(mapValue({ v: '0.25' }, def()).value, 0.25);
    assert.equal(mapValue({ v: 'n/a' }, def()).problem, 'not_numeric');
    assert.equal(mapValue({ v: '' }, def()).problem, 'not_numeric');
  });

  it('maps booleans to 0/1', () => {
    assert.equal(mapValue({ v: true }, def()).value, 1);
  });

  it('treats null as unreadable without a problem', () => {
    assert.deepEqual(mapValue({ v: null }, def()), { value: null, raw: null });
  });
});
