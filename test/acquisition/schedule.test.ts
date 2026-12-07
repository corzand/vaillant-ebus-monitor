import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Acquisition, nextAligned } from '../../src/acquisition/acquisition.ts';
import type { BusMonitor } from '../../src/acquisition/bus-monitor.ts';
import type { Poller, RoundResult } from '../../src/acquisition/poller.ts';
import type { TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import type { MetricGroup } from '../../src/catalog/types.ts';
import type { Store } from '../../src/store/store.ts';

const MIN = 60_000;
const at = (time: string) => Date.parse(`2026-11-20T${time}Z`);

describe('nextAligned', () => {
  it('starts at the next start of a minute', () => {
    assert.equal(nextAligned(at('12:00:30.250'), MIN), at('12:01:00'));
  });

  it('keeps to the minute when the timer fires late, so lateness does not add up (setInterval drifted ~23 s a day)', () => {
    assert.equal(nextAligned(at('12:01:00.016'), MIN, at('12:01:00')), at('12:02:00'));
    assert.equal(nextAligned(at('12:01:00.900'), MIN, at('12:01:00')), at('12:02:00'));
  });

  it('does not run twice in the same minute when the timer fires a little early', () => {
    assert.equal(nextAligned(at('12:00:59.999'), MIN, at('12:01:00')), at('12:02:00'));
  });

  it('skips the missed runs when the timer is late by more than an interval', () => {
    assert.equal(nextAligned(at('12:03:10'), MIN, at('12:01:00')), at('12:04:00'));
  });

  it('starts again from the clock after an NTP step backwards', () => {
    assert.equal(nextAligned(at('11:56:00.016'), MIN, at('12:01:00')), at('11:57:00'));
  });

  it('works for the 15-minute counters', () => {
    assert.equal(nextAligned(at('12:07:12'), 15 * MIN), at('12:15:00'));
    assert.equal(nextAligned(at('12:15:00.020'), 15 * MIN, at('12:15:00')), at('12:30:00'));
  });
});

describe('Acquisition schedule', () => {
  it('reads once at start, then at the start of every minute and every quarter of an hour', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: at('12:13:30') });
    const starts: Record<string, string[]> = { process: [], counter: [] };
    const round = (group: MetricGroup): RoundResult => ({
      group,
      stamp: { monoMs: 0 },
      values: {},
      requests: 1,
      failedRequests: 0,
      transportFailures: 0,
      retried: 0,
      recovered: 0,
      signal: true,
      problems: [],
    });
    const poller = {
      readGroup: async (group: MetricGroup) => {
        if (group !== 'parameter') starts[group]!.push(new Date().toISOString().slice(11, 19));
        return round(group);
      },
    } as unknown as Poller;
    const store = { addRound: () => {}, flush: () => ({ pending: 0 }) } as unknown as Store;
    const bus = { onRound: () => undefined } as unknown as BusMonitor;
    const acq = new Acquisition(
      { poller, store, bus, timeKeeper: {} as TimeKeeper, log: () => {} },
      { processIntervalSec: 60, counterIntervalSec: 900, flushIntervalSec: 300 },
    );
    try {
      acq.start();
      for (let s = 0; s < 4 * 60; s++) {
        mock.timers.tick(1000);
        await new Promise((resolve) => setImmediate(resolve));
      }
      await acq.stop();
      assert.deepEqual(starts['process'], ['12:13:30', '12:14:00', '12:15:00', '12:16:00', '12:17:00']);
      assert.deepEqual(starts['counter'], ['12:13:30', '12:15:00']);
    } finally {
      mock.timers.reset();
    }
  });
});
