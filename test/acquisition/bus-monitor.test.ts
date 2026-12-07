import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BusMonitor } from '../../src/acquisition/bus-monitor.ts';
import type { RoundResult } from '../../src/acquisition/poller.ts';

let mono = 0;
type Outcome = 'ok' | 'unreachable' | 'no_signal' | 'unknown_messages';

const round = (outcome: Outcome): RoundResult => ({
  group: 'process',
  stamp: { monoMs: (mono += 60_000) },
  values: {},
  requests: 4,
  failedRequests: outcome === 'ok' ? 0 : 4,
  transportFailures: outcome === 'unreachable' ? 4 : 0,
  retried: 0,
  recovered: 0,
  signal: outcome === 'unreachable' ? null : outcome !== 'no_signal',
  problems: [],
});

describe('BusMonitor', () => {
  it('declares the bus down after 3 consecutive failed rounds and reports the outage when it ends', () => {
    const bus = new BusMonitor(3);
    bus.onRound(round('ok'));
    const first = round('unreachable');
    bus.onRound(first);
    bus.onRound(round('unreachable'));
    assert.equal(bus.isDown(), false);
    bus.onRound(round('unreachable'));
    assert.equal(bus.isDown(), true);
    assert.equal(bus.downSince(), first.stamp);

    const recovery = round('ok');
    assert.deepEqual(bus.onRound(recovery), { start: first.stamp, end: recovery.stamp, failedRounds: 3 });
    assert.equal(bus.isDown(), false);
    assert.equal(bus.lastSuccessfulRound(), recovery.stamp);
  });

  it('treats "ebusd running but no signal on the bus" as an outage (stick or wires disconnected)', () => {
    const bus = new BusMonitor(2);
    bus.onRound(round('no_signal'));
    bus.onRound(round('no_signal'));
    assert.equal(bus.isDown(), true);
  });

  it('does not treat messages unknown to ebusd as an outage (catalog problem)', () => {
    const bus = new BusMonitor(1);
    bus.onRound(round('unknown_messages'));
    assert.equal(bus.isDown(), false);
  });

  it('does not report short hiccups', () => {
    const bus = new BusMonitor(3);
    bus.onRound(round('unreachable'));
    bus.onRound(round('unreachable'));
    assert.equal(bus.onRound(round('ok')), undefined);
  });

  it('counts a round with at least one answer as a success', () => {
    const bus = new BusMonitor(1);
    assert.equal(bus.onRound({ ...round('unreachable'), transportFailures: 3, signal: true }), undefined);
    assert.equal(bus.isDown(), false);
  });
});
