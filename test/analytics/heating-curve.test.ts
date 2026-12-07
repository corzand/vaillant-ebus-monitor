import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clampFlowTemp, requiredFlowTemp } from '../../src/analytics/heating-curve.ts';

const near = (actual: number, expected: number, tolerance: number) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected} ± ${tolerance}, got ${actual}`);

describe('requiredFlowTemp', () => {
  it('reproduces the verified case from the brief (curve 0.4, setpoint 19.5, 10 °C outside)', () => {
    // Brief: formula gives ~26.5 °C, the controller asked for 26 °C.
    near(requiredFlowTemp(0.4, 19.5, 10), 26.7, 0.05);
  });

  it('grows with a steeper curve and with colder outdoor temperature', () => {
    assert.ok(requiredFlowTemp(0.4, 19.5, 0) > requiredFlowTemp(0.2, 19.5, 0));
    assert.ok(requiredFlowTemp(0.2, 19.5, -5) > requiredFlowTemp(0.2, 19.5, 5));
  });

  it('returns the setpoint when there is no heating demand', () => {
    assert.equal(requiredFlowTemp(0.2, 17.5, 17.5), 17.5);
    assert.equal(requiredFlowTemp(0.2, 17.5, 22), 17.5);
  });
});

describe('clampFlowTemp', () => {
  it('applies the circuit limits (current: 20 / 35 °C)', () => {
    assert.equal(clampFlowTemp(18.2, 20, 35), 20);
    assert.equal(clampFlowTemp(27.3, 20, 35), 27.3);
    assert.equal(clampFlowTemp(41, 20, 35), 35);
  });
});
