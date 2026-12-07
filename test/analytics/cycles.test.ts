import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectCycles, summarizeCycles, type CompressorSample } from '../../src/analytics/cycles.ts';

const T0 = Date.UTC(2026, 10, 12, 6, 0) / 1000;
const MAX_GAP = 180;

/** One sample per minute from T0; 1 = running, 0 = stopped, null = unreadable. */
function perMinute(states: readonly (0 | 1 | null)[]): CompressorSample[] {
  return states.map((s, i) => ({ ts: T0 + i * 60, on: s === null ? null : s === 1 }));
}

describe('detectCycles', () => {
  it('finds a complete cycle between the first running and the first stopped sample', () => {
    const cycles = detectCycles(perMinute([0, 1, 1, 1, 0]), MAX_GAP);
    assert.deepEqual(cycles, [{ start: T0 + 60, end: T0 + 240, complete: true }]);
  });

  it('marks as incomplete a cycle already running when the data starts', () => {
    const cycles = detectCycles(perMinute([1, 1, 0]), MAX_GAP);
    assert.deepEqual(cycles, [{ start: T0, end: T0 + 120, complete: false }]);
  });

  it('keeps a cycle still running at the end of the data open', () => {
    const cycles = detectCycles(perMinute([0, 1, 1]), MAX_GAP);
    assert.deepEqual(cycles, [{ start: T0 + 60, end: undefined, complete: false }]);
  });

  it('marks as incomplete a cycle with a time gap inside', () => {
    const samples = [
      { ts: T0, on: false },
      { ts: T0 + 60, on: true },
      { ts: T0 + 60 + 20 * 60, on: true }, // 20 minutes without data
      { ts: T0 + 60 + 21 * 60, on: false },
    ];
    assert.equal(detectCycles(samples, MAX_GAP)[0]?.complete, false);
  });

  it('keeps a cycle complete across a single unreadable sample, not across a longer unreadable stretch', () => {
    assert.deepEqual(detectCycles(perMinute([0, 1, null, 1, 0]), MAX_GAP), [{ start: T0 + 60, end: T0 + 240, complete: true }]);
    assert.equal(detectCycles(perMinute([0, 1, null, null, null, 1, 0]), MAX_GAP)[0]?.complete, false);
  });

  it('splits two cycles separated by a stop (e.g. a temperature self-test)', () => {
    const cycles = detectCycles(perMinute([0, 1, 1, 0, 0, 1, 1, 0]), MAX_GAP);
    assert.equal(cycles.length, 2);
    assert.ok(cycles.every((c) => c.complete));
  });

  it('does not split a cycle running across midnight', () => {
    const start = Date.UTC(2026, 10, 12, 22, 30) / 1000; // 23:30 in Italy
    const samples = Array.from({ length: 106 }, (_, i) => ({ ts: start + i * 60, on: i > 0 && i < 105 }));
    const cycles = detectCycles(samples, MAX_GAP);
    assert.equal(cycles.length, 1);
    assert.equal(cycles[0]?.complete, true);
    assert.equal(cycles[0]?.end, start + 105 * 60);
  });
});

describe('summarizeCycles', () => {
  it('computes average and minimum duration over complete cycles only', () => {
    const summary = summarizeCycles([
      { start: 0, end: 3600, complete: true },
      { start: 5000, end: 5000 + 1800, complete: true },
      { start: 9000, end: 9300, complete: false },
      { start: 12000, end: undefined, complete: false },
    ]);
    assert.deepEqual(summary, { count: 4, completeCount: 2, avgSec: 2700, minSec: 1800 });
  });

  it('has no durations without complete cycles', () => {
    assert.deepEqual(summarizeCycles([]), { count: 0, completeCount: 0, avgSec: null, minSec: null });
  });
});
