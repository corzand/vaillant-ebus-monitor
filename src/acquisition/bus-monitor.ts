import type { RoundResult } from './poller.ts';
import type { Stamp } from './time-keeper.ts';

export interface BusOutage {
  start: Stamp;
  end: Stamp;
  failedRounds: number;
}

/**
 * Tracks whether the bus is usable. A round fails when ebusd cannot be reached at all, or when it
 * answers but reports no signal on the bus (stick unplugged, bus wires disconnected). Messages
 * ebusd does not know are a catalog problem, not an outage. After `threshold` consecutive failed
 * rounds the bus is considered down; the outage is reported once, when the bus comes back, with
 * its start (first failed round) and end (first good round).
 */
export class BusMonitor {
  private readonly threshold: number;
  private failures = 0;
  private firstFailure: Stamp | undefined;
  private lastSuccess: Stamp | undefined;

  constructor(threshold = 3) {
    this.threshold = threshold;
  }

  /** Returns the outage that just ended, if any. */
  onRound(round: RoundResult): BusOutage | undefined {
    if (round.requests === 0) return undefined;
    const failed = round.transportFailures === round.requests || round.signal === false;
    if (failed) {
      if (this.failures === 0) this.firstFailure = round.stamp;
      this.failures++;
      return undefined;
    }
    const outage =
      this.failures >= this.threshold && this.firstFailure
        ? { start: this.firstFailure, end: round.stamp, failedRounds: this.failures }
        : undefined;
    this.failures = 0;
    this.firstFailure = undefined;
    this.lastSuccess = round.stamp;
    return outage;
  }

  isDown(): boolean {
    return this.failures >= this.threshold;
  }

  downSince(): Stamp | undefined {
    return this.isDown() ? this.firstFailure : undefined;
  }

  lastSuccessfulRound(): Stamp | undefined {
    return this.lastSuccess;
  }
}
