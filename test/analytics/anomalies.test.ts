import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_THRESHOLDS,
  detectAnomalies,
  type AnomalyKind,
  type AnomalyThresholds,
  type ProcessRow,
} from '../../src/analytics/anomalies.ts';
import type { Cycle } from '../../src/analytics/cycles.ts';

const T0 = Date.UTC(2026, 10, 12, 6, 0) / 1000;
const MAX_GAP = 180;
const THRESHOLDS: AnomalyThresholds = { ...DEFAULT_THRESHOLDS, outdoorShutdown: 16 };

/** Healthy steady state: compressor on, 25/21 °C flow/return, 3 °C above the 22 °C request, 10 °C outside. */
const NORMAL: Omit<ProcessRow, 'ts'> = {
  compressorOn: true,
  flowTemp: 25,
  returnTemp: 21,
  flowSetpoint: 22,
  outdoorTemp: 10,
  heaterOn: false,
  errorCode: 0,
};

/** `minutes + 1` rows, one per minute from `from`, with the given overrides. */
function rows(minutes: number, override: Partial<ProcessRow> = {}, from = T0): ProcessRow[] {
  return Array.from({ length: minutes + 1 }, (_, i) => ({ ...NORMAL, ...override, ts: from + i * 60 }));
}

const kinds = (r: ProcessRow[], cycles: Cycle[] = []): AnomalyKind[] =>
  detectAnomalies(r, cycles, THRESHOLDS, MAX_GAP).map((a) => a.kind);

describe('detectAnomalies', () => {
  it('finds nothing in a healthy steady state', () => {
    assert.deepEqual(kinds(rows(120)), []);
  });

  describe('flow/return gap above 8 °C', () => {
    it('is flagged when it lasts 10 minutes', () => {
      assert.deepEqual(kinds(rows(10, { returnTemp: 16.5 })), ['high_delta_t']);
    });

    it('is ignored when shorter (start-up transient)', () => {
      assert.deepEqual(kinds(rows(9, { returnTemp: 16.5 })), []);
    });

    it('is not flagged at exactly 8 °C', () => {
      assert.deepEqual(kinds(rows(30, { returnTemp: 17 })), []);
    });

    it('is not flagged with the compressor stopped', () => {
      assert.deepEqual(kinds(rows(30, { returnTemp: 10, compressorOn: false })), []);
    });

    it('is not flagged when a data gap splits it into short runs', () => {
      const split = [...rows(8, { returnTemp: 16 }), ...rows(8, { returnTemp: 16 }, T0 + 30 * 60)];
      assert.deepEqual(kinds(split), []);
    });
  });

  describe('mean flow of a cycle above the request', () => {
    const cycleOf = (minutes: number, complete = true): Cycle => ({ start: T0, end: T0 + minutes * 60, complete });

    it('is flagged when the cycle mean is more than 5 °C above the request', () => {
      assert.deepEqual(kinds(rows(30, { flowTemp: 27.5 }), [cycleOf(30)]), ['flow_above_request']);
    });

    it('is not flagged at exactly 5 °C', () => {
      assert.deepEqual(kinds(rows(30, { flowTemp: 27 }), [cycleOf(30)]), []);
    });

    it('judges the mean, not the overshoot at the end of a normal cycle', () => {
      // 22 → 30 °C: 8 °C above the request at the end, 4 °C on average.
      const r = rows(30).map((row, i) => ({ ...row, flowTemp: 22 + (8 * i) / 30 }));
      assert.deepEqual(kinds(r, [cycleOf(30)]), []);
    });

    it('does not flag a long cycle close to the request (18 Nov 2026: 7 h, 24 °C against 21.5)', () => {
      assert.deepEqual(kinds(rows(420, { flowTemp: 24, flowSetpoint: 21.5 }), [cycleOf(420)]), []);
    });

    it('leaves out the minutes with no request', () => {
      assert.deepEqual(kinds(rows(30, { flowTemp: 27.5, flowSetpoint: 0 }), [cycleOf(30)]), []);
    });

    it('does not judge incomplete cycles', () => {
      assert.deepEqual(kinds(rows(30, { flowTemp: 27.5 }), [cycleOf(30, false)]), []);
    });
  });

  describe('compressor running above the outdoor shutdown threshold', () => {
    it('is flagged after 15 minutes', () => {
      assert.deepEqual(kinds(rows(15, { outdoorTemp: 16.5 })), ['running_above_shutdown']);
    });

    it('is not flagged with the compressor stopped', () => {
      assert.deepEqual(kinds(rows(60, { outdoorTemp: 18, compressorOn: false })), []);
    });
  });

  it('flags the electric heater as soon as it is on', () => {
    assert.deepEqual(kinds(rows(0, { heaterOn: true })), ['heater_on']);
  });

  it('flags a controller error as soon as it appears', () => {
    assert.deepEqual(kinds(rows(0, { errorCode: 5 })), ['controller_error']);
  });

  describe('short cycles', () => {
    const cycle = (minutes: number, complete = true): Cycle => ({ start: T0, end: T0 + minutes * 60, complete });

    it('flags a complete cycle under 15 minutes', () => {
      assert.deepEqual(kinds([], [cycle(14)]), ['short_cycle']);
    });

    it('does not flag a 15-minute cycle', () => {
      assert.deepEqual(kinds([], [cycle(15)]), []);
    });

    it('does not judge incomplete cycles, whose duration is unknown', () => {
      assert.deepEqual(kinds([], [cycle(5, false)]), []);
    });
  });

  it('returns anomalies sorted by start time', () => {
    const r = [...rows(0, { errorCode: 3 }, T0 + 3600), ...rows(0, { heaterOn: true }, T0 + 7200)];
    const result = detectAnomalies(r, [{ start: T0, end: T0 + 300, complete: true }], THRESHOLDS, MAX_GAP);
    assert.deepEqual(result.map((a) => a.kind), ['short_cycle', 'controller_error', 'heater_on']);
  });
});
