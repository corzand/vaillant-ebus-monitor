import type { MetricGroup } from '../catalog/types.ts';
import type { Logger } from '../log.ts';
import type { Store } from '../store/store.ts';
import type { BusMonitor } from './bus-monitor.ts';
import type { Poller, RoundResult } from './poller.ts';
import type { TimeKeeper } from './time-keeper.ts';

export interface AcquisitionOptions {
  processIntervalSec: number;
  counterIntervalSec: number;
  flushIntervalSec: number;
}

export interface Health {
  ok: boolean;
  clockSynced: boolean;
  busDown: boolean;
  /** Seconds since the last process round with at least one answer from ebusd. */
  lastSuccessAgeSec: number | null;
  lastFlushError: string | null;
}

/**
 * Next run of a job aligned on multiples of `intervalMs` (e.g. the start of each minute).
 * After the run planned at `plannedMs` the next one is simply one interval later, so lateness of the
 * timers does not add up: with `setInterval` the rounds drifted by ~23 s a day on the Pi (16-20 Nov 2026).
 * If the wall clock moved meanwhile (timer late by more than an interval, clock stepped by NTP), the
 * schedule starts again from the next multiple after `nowMs`. A timer firing a little early does not
 * cause a second run in the same interval.
 */
export function nextAligned(nowMs: number, intervalMs: number, plannedMs?: number): number {
  if (plannedMs !== undefined) {
    const next = plannedMs + intervalMs;
    if (next > nowMs && next - nowMs <= 1.5 * intervalMs) return next;
  }
  return (Math.floor(nowMs / intervalMs) + 1) * intervalMs;
}

/** Schedules the reading rounds and the periodic flush. */
export class Acquisition {
  private readonly poller: Poller;
  private readonly store: Store;
  private readonly bus: BusMonitor;
  private readonly timeKeeper: TimeKeeper;
  private readonly options: AcquisitionOptions;
  private readonly log: Logger;
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly busy = new Set<string>();
  private readonly lastRounds = new Map<MetricGroup, RoundResult>();
  private readonly problemSignature = new Map<MetricGroup, string>();
  private lastFlushError: string | null = null;

  constructor(
    deps: { poller: Poller; store: Store; bus: BusMonitor; timeKeeper: TimeKeeper; log: Logger },
    options: AcquisitionOptions,
  ) {
    this.poller = deps.poller;
    this.store = deps.store;
    this.bus = deps.bus;
    this.timeKeeper = deps.timeKeeper;
    this.log = deps.log;
    this.options = options;
  }

  /** Process and parameters, every minute. Skipped if the previous tick is still running. */
  async processTick(): Promise<void> {
    await this.exclusive('process', async () => {
      // Cached values younger than ~the interval are fine (e.g. seen passively on the bus).
      const maxAge = Math.max(1, this.options.processIntervalSec - 10);
      const process = await this.runGroup('process', maxAge);
      const outage = this.bus.onRound(process);
      if (outage) {
        this.store.addEvent('bus_down', outage.start, { failedRounds: outage.failedRounds }, outage.end);
        this.log('warn', 'ebusd answering again after an outage', { failedRounds: outage.failedRounds });
      }
      await this.runGroup('parameter', maxAge);
    });
  }

  async counterTick(): Promise<void> {
    await this.exclusive('counter', () => this.runGroup('counter', Math.floor(this.options.counterIntervalSec / 3)).then(() => {}));
  }

  flush(): void {
    try {
      const result = this.store.flush();
      this.lastFlushError = null;
      if (result.pending > 0) this.log('warn', 'clock not synchronised: readings kept in memory', { pending: result.pending });
    } catch (err) {
      this.lastFlushError = (err as Error).message;
      this.log('error', 'flush failed', { error: this.lastFlushError });
    }
  }

  start(): void {
    this.every(this.options.processIntervalSec, () => void this.processTick());
    this.every(this.options.counterIntervalSec, () => void this.counterTick());
    this.timers.add(setInterval(() => this.flush(), this.options.flushIntervalSec * 1000));
    void this.processTick();
    void this.counterTick();
  }

  async stop(): Promise<void> {
    for (const t of this.timers) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.timers.clear();
    this.flush();
  }

  latest(group: MetricGroup): RoundResult | undefined {
    return this.lastRounds.get(group);
  }

  health(): Health {
    const last = this.bus.lastSuccessfulRound();
    const lastSuccessAgeSec = last ? this.timeKeeper.ageSec(last) : null;
    const fresh = lastSuccessAgeSec !== null && lastSuccessAgeSec <= 3 * this.options.processIntervalSec;
    return {
      ok: fresh && this.lastFlushError === null,
      clockSynced: this.timeKeeper.synced(),
      busDown: this.bus.isDown(),
      lastSuccessAgeSec,
      lastFlushError: this.lastFlushError,
    };
  }

  private async runGroup(group: MetricGroup, maxAgeSec: number): Promise<RoundResult> {
    const round = await this.poller.readGroup(group, maxAgeSec);
    this.lastRounds.set(group, round);
    this.store.addRound(round);
    if (round.retried > 0) {
      // A few times an hour: the count of recovered readings is what tells whether the retry works.
      this.log('info', `${round.group} round: device not answering, read again`, { retried: round.retried, recovered: round.recovered });
    }
    this.logProblemsIfChanged(round);
    return round;
  }

  /** Unverified catalog entries fail every minute until the inventory: log only when the picture changes. */
  private logProblemsIfChanged(round: RoundResult): void {
    const signature = round.problems.map((p) => `${p.key}:${p.problem}`).sort().join(',');
    if (this.problemSignature.get(round.group) === signature) return;
    this.problemSignature.set(round.group, signature);
    if (round.problems.length === 0) this.log('info', `all ${round.group} metrics readable`);
    else this.log('warn', `${round.group} metrics not readable`, { problems: round.problems });
  }

  private async exclusive(name: string, fn: () => Promise<void>): Promise<void> {
    if (this.busy.has(name)) {
      this.log('warn', `${name} round still running, tick skipped`);
      return;
    }
    this.busy.add(name);
    try {
      await fn();
    } catch (err) {
      this.log('error', `${name} round failed`, { error: (err as Error).message });
    } finally {
      this.busy.delete(name);
    }
  }

  /** Runs `fn` every `intervalSec`, aligned on multiples of the interval (e.g. at the start of each minute). */
  private every(intervalSec: number, fn: () => void): void {
    const ms = intervalSec * 1000;
    let planned: number | undefined;
    const arm = (): void => {
      planned = nextAligned(Date.now(), ms, planned);
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        arm();
        fn();
      }, planned - Date.now());
      this.timers.add(timer);
    };
    arm();
  }
}
