import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import type { PanelView } from './documents.ts';
import { PanelLink } from './link.ts';
import { PyronixError, type PyronixConfig, type PyronixFailure } from './protocol.ts';

/**
 * The home's alarm through PyronixCloud. The panel takes one session at a time, and the phone's app needs
 * it too: this connects only when a person asks, and lets go as soon as nobody is looking. What the panel said
 * stays in memory, never in the database, which is copied to a bucket. By itself it only reads: the commands are
 * made in src/control/alarm.ts.
 */

export interface AlarmTimes {
  /** The page asks every couple of seconds: without it for this long, nobody is looking. */
  lookSec: number;
  /** At most this long after the last press, also with a page left open on a screen. */
  liveSec: number;
  /** After a session the cloud may not hear the panel for some 35 s: the connection, and only that, is tried again. */
  retrySec: number;
  retries: number;
  /** Credentials refused are not tried again for this long: a panel may lock its keypads after a few. */
  refusedSec: number;
}
const TIMES: AlarmTimes = { lookSec: 20, liveSec: 5 * 60, retrySec: 10, retries: 5, refusedSec: 15 * 60 };

export interface AlarmView {
  connection: 'off' | 'connecting' | 'live';
  /** Why the last connection failed or dropped; null when it did not. */
  failure: PyronixFailure | null;
  /** What the panel last said, and when it was last known to be so; null = never since the app started. */
  panel: PanelView | null;
  readTs: UnixSeconds | null;
}

/** Failures that another try may not meet again. */
const AGAIN: readonly PyronixFailure[] = ['notPolling', 'offline', 'protocol'];

const now = (): UnixSeconds => Math.floor(Date.now() / 1000);

export class HomeAlarm {
  private readonly config: PyronixConfig;
  private readonly log: Logger;
  private readonly times: AlarmTimes;
  private link: PanelLink | null = null;
  private live = false;
  private failure: PyronixFailure | null = null;
  private panel: PanelView | null = null;
  private readTs: UnixSeconds | null = null;
  private pressedTs = -Infinity;
  /** Until when somebody is taken to be looking. */
  private lookedUntil = -Infinity;
  private openedMs = 0;
  private refusedTs = -Infinity;
  private tries = 0;
  private retry: NodeJS.Timeout | null = null;
  private watch: NodeJS.Timeout | null = null;
  /** The command under way: told of each change, and with null that the session is over. */
  private waiting: ((panel: PanelView | null) => void) | null = null;

  constructor(config: PyronixConfig, log: Logger, times: Partial<AlarmTimes> = {}) {
    this.config = config;
    this.log = log;
    this.times = { ...TIMES, ...times };
  }

  /** What is known; also a sign that somebody is looking, and will be for `forSec`: a watch whose screen goes dark comes back. */
  look(forSec = 0): AlarmView {
    this.lookedUntil = Math.max(this.lookedUntil, now() + Math.max(forSec, this.times.lookSec));
    if (this.live) this.readTs = now();
    return { connection: this.live ? 'live' : this.link || this.retry ? 'connecting' : 'off', failure: this.failure, panel: this.panel, readTs: this.readTs };
  }

  /** A person wants to see the alarm as it is now. */
  connect(): AlarmView {
    this.pressedTs = now();
    if (!this.link && !this.retry && now() - this.refusedTs >= this.times.refusedSec) {
      this.tries = 0;
      this.failure = null;
      this.open();
    }
    return this.look();
  }

  /** The panel as it is now, for who is about to send it a command; null = not connected. */
  livePanel(): PanelView | null {
    return this.live ? this.panel : null;
  }

  /** Sends the panel a person's command, once and only from src/control/alarm.ts; false = nothing was sent. */
  send(payload: Buffer): boolean {
    if (!this.link?.send(payload)) return false;
    this.pressedTs = now();
    return true;
  }

  /**
   * The same, and waits for what `outcome` makes of what the panel says next: `unconfirmed` = it may have taken
   * effect.
   */
  async command<T>(payload: Buffer, outcome: (panel: PanelView) => T | null, waitSec: number): Promise<T | 'unconfirmed' | 'notSent'> {
    if (this.waiting || !this.send(payload)) return 'notSent';
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise((resolve) => {
        timer = setTimeout(() => resolve('unconfirmed'), waitSec * 1000);
        this.waiting = (panel) => {
          const result = panel ? outcome(panel) : 'unconfirmed';
          if (result !== null) resolve(result);
        };
      });
    } finally {
      clearTimeout(timer);
      this.waiting = null;
    }
  }

  /** Lets the phone's app in. */
  close(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.link?.close();
    this.stopWatch();
  }

  private open(): void {
    this.tries += 1;
    this.openedMs = Date.now();
    this.watch ??= setInterval(() => this.check(), 1000).unref();
    this.link = new PanelLink(this.config, {
      update: (panel) => {
        if (!this.live) this.log('info', 'alarm panel connected', { firmware: panel.firmware, areas: panel.areas.length, inputs: panel.inputs.length, outputs: panel.outputs.length, sec: Math.round((Date.now() - this.openedMs) / 1000) });
        this.live = true;
        this.failure = null;
        this.tries = 0;
        this.panel = panel;
        this.readTs = now();
        this.waiting?.(panel);
      },
      end: (error) => this.ended(error),
    });
  }

  private ended(error: PyronixError | null): void {
    if (this.live) this.readTs = now();
    this.link = null;
    this.live = false;
    this.waiting?.(null);
    if (!error) return;
    this.log('warn', 'alarm panel not connected', { error: error.message });
    this.failure = error.kind;
    if (error.kind === 'credentials') this.refusedTs = now();
    // `protocol` too: a new session may begin with what was left of the one before.
    if (AGAIN.includes(error.kind) && this.tries < this.times.retries && this.wanted()) {
      this.retry = setTimeout(() => {
        this.retry = null;
        if (this.wanted()) this.open();
      }, this.times.retrySec * 1000).unref();
    }
  }

  /** Somebody is looking, or a command has not had its answer. */
  private wanted(): boolean {
    return this.waiting !== null || (now() < this.lookedUntil && now() - this.pressedTs < this.times.liveSec);
  }

  private check(): void {
    if (!this.wanted()) this.close();
    else if (!this.link && !this.retry) this.stopWatch();
  }

  private stopWatch(): void {
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
  }
}
