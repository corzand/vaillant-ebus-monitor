import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { syncCheck, TimeKeeper } from '../../src/acquisition/time-keeper.ts';
import { FakeClocks } from '../support/fake-ebusd.ts';

const REAL_NOW = Date.UTC(2026, 10, 13, 6, 0) / 1000;

function keeper(clocks: FakeClocks) {
  return new TimeKeeper(() => clocks.synced, () => clocks.wallMs, () => clocks.monoMs);
}

describe('TimeKeeper', () => {
  it('converts a stamp to wall-clock time when synchronised', () => {
    const clocks = new FakeClocks(REAL_NOW * 1000);
    const tk = keeper(clocks);
    const s = tk.stamp();
    clocks.advance(90);
    assert.equal(tk.toUnix(s), REAL_NOW);
  });

  it('gives no time while the clock is not synchronised', () => {
    const clocks = new FakeClocks(0);
    clocks.synced = false;
    assert.equal(keeper(clocks).toUnix({ monoMs: clocks.monoMs }), null);
  });

  it('assigns the right time retroactively once NTP corrects the clock after boot', () => {
    // Boot after a power cut: the wall clock is wrong (1970) and not synchronised.
    const clocks = new FakeClocks(0);
    clocks.synced = false;
    const tk = keeper(clocks);
    const readingAtBoot = tk.stamp();
    clocks.advance(600); // 10 minutes later NTP syncs and the wall clock jumps to the real time
    clocks.wallMs = (REAL_NOW + 600) * 1000;
    clocks.synced = true;
    assert.equal(tk.toUnix(readingAtBoot), REAL_NOW);
  });

  it('measures ages on the monotonic clock even without synchronisation', () => {
    const clocks = new FakeClocks(0);
    clocks.synced = false;
    const tk = keeper(clocks);
    const s = tk.stamp();
    clocks.advance(42);
    assert.equal(tk.ageSec(s), 42);
  });
});

describe('syncCheck', () => {
  it('assumes a synchronised clock when no marker file is configured', () => {
    assert.equal(syncCheck(undefined)(), true);
  });

  it('follows the existence of the marker file', () => {
    assert.equal(syncCheck('/definitely/not/here/synchronized')(), false);
    assert.equal(syncCheck(import.meta.filename)(), true);
  });
});
