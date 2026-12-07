import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cycleRegime, lowRegimeStretches, type RegimeSample } from '../../src/analytics/regime.ts';

const T0 = Date.UTC(2026, 10, 18, 13, 41) / 1000;

/** One sample per minute: `ramp` minutes at (`rampMod` %, 1.2 kW), then `steady` minutes at (1 %, `kw`). */
function cycle(ramp: number, rampMod: number, steady: number, kw: number): RegimeSample[] {
  return Array.from({ length: ramp + steady }, (_, m) =>
    m < ramp ? { ts: T0 + m * 60, modulation: rampMod, power: 1.2 } : { ts: T0 + m * 60, modulation: 1, power: kw },
  );
}
const end = (samples: RegimeSample[]) => samples.at(-1)!.ts + 60;

describe('cycleRegime', () => {
  it('finds the normal regime of a typical cycle (ramp to 56 %, then 0.5 kW)', () => {
    const s = cycle(6, 56, 30, 0.5);
    assert.deepEqual(cycleRegime(s, T0, end(s)), { steadyKw: 0.5, peakModulation: 56, lowRegime: false });
  });

  it('finds the low regime of 18 Nov 2026 (0.3 kW)', () => {
    const s = cycle(6, 24, 400, 0.3);
    assert.deepEqual(cycleRegime(s, T0, end(s)), { steadyKw: 0.3, peakModulation: 24, lowRegime: true });
  });

  it('counts 0.4 kW as low, 0.5 kW as normal', () => {
    const at = (kw: number) => {
      const s = cycle(10, 30, 20, kw);
      return cycleRegime(s, T0, end(s)).lowRegime;
    };
    assert.equal(at(0.4), true);
    assert.equal(at(0.5), false);
  });

  it('leaves the first 10 minutes out of the steady power, even at low power', () => {
    // 10 minutes at 1.2 kW, then exactly the 10 steady minutes needed.
    const s = cycle(10, 40, 10, 0.3);
    assert.equal(cycleRegime(s, T0, end(s)).steadyKw, 0.3);
  });

  it('does not judge a cycle with fewer than 10 minutes after the ramp', () => {
    const s = cycle(10, 40, 9, 0.3);
    assert.deepEqual(cycleRegime(s, T0, end(s)), { steadyKw: null, peakModulation: 40, lowRegime: null });
  });

  it('ignores the minutes outside the cycle and those with the compressor stopped', () => {
    const s = [
      { ts: T0 - 60, modulation: 0, power: 0 },
      ...cycle(10, 30, 20, 0.5),
      { ts: T0 + 30 * 60, modulation: 0, power: 0.05 },
    ];
    const withStop = s.map((x, i) => (i === 20 ? { ...x, modulation: 0, power: 0 } : x));
    assert.equal(cycleRegime(withStop, T0, T0 + 31 * 60).steadyKw, 0.5);
  });

  it('uses the power alone when the modulation is unknown', () => {
    const s = cycle(10, 30, 20, 0.3).map((x) => ({ ...x, modulation: null }));
    assert.deepEqual(cycleRegime(s, T0, end(s)), { steadyKw: 0.3, peakModulation: null, lowRegime: true });
  });
});

describe('lowRegimeStretches', () => {
  /** One sample per minute from T0, power from `kw(minute)`, modulation 1 % (running). */
  const minutes = (n: number, kw: (m: number) => number): RegimeSample[] =>
    Array.from({ length: n }, (_, m) => ({ ts: T0 + m * 60, modulation: 1, power: kw(m) }));

  it('finds the low regime of the 9-hour cycle of 3 Dec 2026, half way through and across its defrosts', () => {
    const rows = JSON.parse(readFileSync(new URL('./fixtures/cycle-2026-12-03.json', import.meta.url), 'utf8')) as [number, number, number][];
    const samples = rows.map(([ts, modulation, power]) => ({ ts, modulation, power }));
    const start = samples[0]!.ts;
    const stretches = lowRegimeStretches(samples, start, samples.at(-1)!.ts + 60);
    const local = (ts: number) => new Date(ts * 1000).toLocaleTimeString('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });
    assert.deepEqual(
      stretches.map((s) => [local(s.start), local(s.end), s.steadyKw]),
      [['05:16', '09:36', 0.4]],
    );
    // The median power of the whole cycle stays in the normal regime.
    assert.equal(cycleRegime(samples, start, samples.at(-1)!.ts + 60).lowRegime, false);
  });

  it('joins low minutes across a break of 5 minutes, splits them across 6', () => {
    const withBreak = (len: number) => minutes(80, (m) => (m >= 40 && m < 40 + len ? 0.9 : 0.3));
    assert.deepEqual(lowRegimeStretches(withBreak(5), T0, T0 + 80 * 60), [{ start: T0 + 600, end: T0 + 80 * 60, steadyKw: 0.3 }]);
    assert.deepEqual(lowRegimeStretches(withBreak(6), T0, T0 + 80 * 60), [
      { start: T0 + 600, end: T0 + 40 * 60, steadyKw: 0.3 },
      { start: T0 + 46 * 60, end: T0 + 80 * 60, steadyKw: 0.3 },
    ]);
  });

  it('ignores stretches under 20 minutes and the start ramp', () => {
    // Low during the ramp (minutes 0–9) and for 19 minutes later on.
    const s = minutes(60, (m) => (m < 10 || (m >= 30 && m < 49) ? 0.3 : 0.6));
    assert.deepEqual(lowRegimeStretches(s, T0, T0 + 3600), []);
    const twenty = minutes(60, (m) => (m >= 30 && m < 50 ? 0.3 : 0.6));
    assert.deepEqual(lowRegimeStretches(twenty, T0, T0 + 3600), [{ start: T0 + 1800, end: T0 + 3000, steadyKw: 0.3 }]);
  });

  it('finds nothing in a normal cycle with scattered minutes at 0.4 kW', () => {
    const s = minutes(60, (m) => (m % 7 === 0 ? 0.4 : 0.5));
    assert.deepEqual(lowRegimeStretches(s, T0, T0 + 3600), []);
  });

  it('does not count minutes with the compressor stopped or the power unknown', () => {
    const s = minutes(60, () => 0.3).map((x, i) => (i >= 10 ? { ...x, modulation: 0, power: i < 40 ? 0 : null } : x));
    assert.deepEqual(lowRegimeStretches(s, T0, T0 + 3600), []);
  });
});
