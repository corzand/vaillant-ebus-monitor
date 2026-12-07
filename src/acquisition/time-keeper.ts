import { existsSync } from 'node:fs';
import type { UnixSeconds } from '../analytics/types.ts';

/** Moment of a reading on the monotonic clock, which is reliable even when the wall clock is not. */
export interface Stamp {
  monoMs: number;
}

/**
 * The Pi has no battery-backed clock: after a power cut it boots with a wrong time until NTP syncs.
 * Readings are stamped with the monotonic clock and converted to wall-clock time only once the
 * system clock is synchronised: `now − (monoNow − monoStamp)`. This stays exact as long as the
 * process is not restarted in between.
 */
export class TimeKeeper {
  private readonly isSynced: () => boolean;
  private readonly wallMs: () => number;
  private readonly monoMs: () => number;

  constructor(isSynced: () => boolean, wallMs: () => number = Date.now, monoMs: () => number = () => performance.now()) {
    this.isSynced = isSynced;
    this.wallMs = wallMs;
    this.monoMs = monoMs;
  }

  stamp(): Stamp {
    return { monoMs: this.monoMs() };
  }

  synced(): boolean {
    return this.isSynced();
  }

  /** Wall-clock time of a stamp, or `null` while the clock is not synchronised. */
  toUnix(stamp: Stamp): UnixSeconds | null {
    if (!this.isSynced()) return null;
    return Math.round((this.wallMs() - (this.monoMs() - stamp.monoMs)) / 1000);
  }

  /** Age of a stamp in seconds, available even without synchronisation. */
  ageSec(stamp: Stamp): number {
    return (this.monoMs() - stamp.monoMs) / 1000;
  }
}

/**
 * Clock-sync check based on a marker file (on systemd-timesyncd systems:
 * `/run/systemd/timesync/synchronized`, to be verified on the Pi and mounted read-only into the container).
 * Without a configured file the clock is assumed synchronised (development).
 */
export function syncCheck(markerFile: string | undefined): () => boolean {
  if (!markerFile) return () => true;
  return () => existsSync(markerFile);
}
