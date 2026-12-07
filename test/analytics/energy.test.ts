import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cop, cumulativeIncrease, integrateKwh, type PowerSample } from '../../src/analytics/energy.ts';

const T0 = Date.UTC(2026, 10, 12, 6, 0) / 1000;
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);

function constantPower(kw: number | null, minutes: number, from = T0): PowerSample[] {
  return Array.from({ length: minutes + 1 }, (_, i) => ({ ts: from + i * 60, kw }));
}

describe('integrateKwh', () => {
  it('integrates a constant power: 0.3 kW for one hour is 0.3 kWh (compressor at minimum, brief)', () => {
    const { kwh, coveredSec } = integrateKwh(constantPower(0.3, 60), 180);
    near(kwh, 0.3);
    assert.equal(coveredSec, 3600);
  });

  it('skips intervals longer than the maximum gap instead of guessing', () => {
    const samples = [...constantPower(1, 30), ...constantPower(1, 30, T0 + 60 * 60)];
    const { kwh, coveredSec } = integrateKwh(samples, 180);
    near(kwh, 1);
    assert.equal(coveredSec, 3600);
  });

  it('skips intervals that start at an unreadable sample', () => {
    const samples: PowerSample[] = [
      { ts: T0, kw: 1 },
      { ts: T0 + 60, kw: null },
      { ts: T0 + 120, kw: 1 },
      { ts: T0 + 180, kw: 1 },
    ];
    const { kwh, coveredSec } = integrateKwh(samples, 180);
    near(kwh, 2 / 60);
    assert.equal(coveredSec, 120);
  });
});

describe('cumulativeIncrease', () => {
  it('reproduces the counters read on the display (brief, 11 → 12 November 2026)', () => {
    assert.equal(cumulativeIncrease([13170, 13171, 13173]), 3); // compressor hours
    assert.equal(cumulativeIncrease([7551, 7553, 7555]), 4); // starts
  });

  it('handles the monthly reset of the electric energy counter', () => {
    assert.equal(cumulativeIncrease([46, 47, 48, 0, 1]), 3);
    assert.equal(cumulativeIncrease([48, 2]), 2); // reset happened between two readings
  });

  it('skips unreadable values', () => {
    assert.equal(cumulativeIncrease([46, null, 48]), 2);
    assert.equal(cumulativeIncrease([null]), 0);
  });
});

describe('cop', () => {
  it('is thermal over electric energy (brief: ~2 kW thermal at ~0.3 kW electric)', () => {
    near(cop(2, 0.3) ?? NaN, 2 / 0.3);
  });

  it('is null when the electric energy is too small to be meaningful', () => {
    assert.equal(cop(1, 0), null);
    assert.equal(cop(0.1, 0.01), null);
  });
});
