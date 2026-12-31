import { homeOffsetSec } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';

/**
 * When the hot-water recirculation pump should run, from motion in the bathroom and a probe on the
 * hot pipe at the manifold. Pure: it is told what happens and answers what to do; the controller
 * switches the plug.
 *
 * Measured from 16 December 2026 (18 runs of the old 5-minute routine): with the pump on, the pipe
 * first cools (the cold water of the loop goes by), then rises when the hot water arrives, between
 * 2 and 4 minutes after the start. So the pump runs only when the pipe is cold, and stops as soon as
 * it rises: not at a temperature, because the probe on the plastic pipe lags and reads about 10 °C
 * below the water.
 */

export interface RecircRules {
  /** The pump starts only with the pipe below this (°C on the probe). */
  startBelow: number;
  /** Two readings higher than the one before, in a row: the hot water has arrived. */
  rises: number;
  /** No stop on a rise before this: at the start the pipe can still be settling. */
  minRunSec: number;
  /** Never longer than this. */
  maxSec: number;
  /** After a stop, motion does not start the pump again before this. */
  minPauseSec: number;
  /** The probe reports at least hourly: silent longer than this, it is not trusted. */
  probeStaleSec: number;
  /** Without a probe, the pump runs this long, as the old routine did. */
  fallbackSec: number;
  /**
   * Motion starts the pump only from this minute of the day (home's local time) to this one, which
   * may be past midnight; the same minute for both: all day.
   */
  fromMin: number;
  toMin: number;
}

export const DEFAULT_RULES: RecircRules = {
  startBelow: 30,
  rises: 2,
  minRunSec: 60,
  maxSec: 300,
  minPauseSec: 600,
  probeStaleSec: 75 * 60,
  fallbackSec: 240,
  fromMin: 6 * 60,
  toMin: 23 * 60,
};

/**
 * Limits of a run asked by a person (the watch), as approved by the user on 31 December 2026: the
 * routine's own rules apply too, but settings from the dashboard cannot stretch these.
 */
export const REQUEST_MAX_SEC = 300;
export const REQUEST_PAUSE_SEC = 600;

/** Whether `ts` falls in the hours from `fromMin` to `toMin` (local time; equal: all day). */
export function inHours(ts: UnixSeconds, fromMin: number, toMin: number): boolean {
  if (fromMin === toMin) return true;
  const minute = Math.floor((((ts + homeOffsetSec(ts)) % 86_400) + 86_400) % 86_400 / 60);
  return fromMin < toMin ? minute >= fromMin && minute < toMin : minute >= fromMin || minute < toMin;
}

/** `watch`: asked by a person, from the watch; the others: motion. */
export type StartReason = 'cold' | 'no_probe' | 'watch';
export type StopReason = 'rising' | 'max';
export type SkipReason = 'warm' | 'pause' | 'running' | 'hours';
/** Why a run asked by a person does not start: the hours do not count, someone is there. */
export type RequestSkip = Exclude<SkipReason, 'hours'>;

export type Decision =
  | { action: 'start'; reason: StartReason; temp: number | null }
  | { action: 'stop'; reason: StopReason; temp: number | null; afterSec: number }
  | { action: 'skip'; reason: SkipReason; temp: number | null };

interface Run {
  start: UnixSeconds;
  prev: number | null;
  ups: number;
  withProbe: boolean;
  /** Never longer than this, whatever the rules. */
  capSec: number;
}

export class RecircLogic {
  private current: RecircRules;
  private run: Run | null = null;
  private lastStop = -Infinity;
  /** End of the last run that really was, also before a restart of the app: a request waits for it. */
  private lastRunEnd = -Infinity;
  private probe: { ts: UnixSeconds; temp: number } | null = null;

  constructor(rules: RecircRules = DEFAULT_RULES) {
    this.current = rules;
  }

  get rules(): RecircRules {
    return this.current;
  }

  /** New rules, from the next decision on (a run under way keeps going under them). */
  setRules(rules: RecircRules): void {
    this.current = rules;
  }

  /** Last reading of the probe, if it is recent enough to be trusted. */
  pipeTemp(now: UnixSeconds): number | null {
    return this.probe && now - this.probe.ts <= this.rules.probeStaleSec ? this.probe.temp : null;
  }

  running(): boolean {
    return this.run !== null;
  }

  /** Motion in the bathroom: start the pump, or why not. */
  motion(now: UnixSeconds): Decision {
    const temp = this.pipeTemp(now);
    if (this.run) return { action: 'skip', reason: 'running', temp };
    if (!inHours(now, this.rules.fromMin, this.rules.toMin)) return { action: 'skip', reason: 'hours', temp };
    if (now - this.lastStop < this.rules.minPauseSec) return { action: 'skip', reason: 'pause', temp };
    if (temp !== null && temp >= this.rules.startBelow) return { action: 'skip', reason: 'warm', temp };
    this.run = { start: now, prev: temp, ups: 0, withProbe: temp !== null, capSec: Infinity };
    return { action: 'start', reason: temp === null ? 'no_probe' : 'cold', temp };
  }

  /** Why a run asked now would not start; null: it would. */
  requestSkip(now: UnixSeconds): RequestSkip | null {
    if (this.run) return 'running';
    if (this.requestWait(now) > 0) return 'pause';
    const temp = this.pipeTemp(now);
    return temp !== null && temp >= this.rules.startBelow ? 'warm' : null;
  }

  /** Seconds before a run can be asked again. */
  requestWait(now: UnixSeconds): number {
    return Math.max(0, this.lastRunEnd + Math.max(REQUEST_PAUSE_SEC, this.rules.minPauseSec) - now);
  }

  /** A person asks for hot water: the same run as with motion, at any hour, within limits of its own. */
  request(now: UnixSeconds): Decision {
    const temp = this.pipeTemp(now);
    const reason = this.requestSkip(now);
    if (reason) return { action: 'skip', reason, temp };
    this.run = { start: now, prev: temp, ups: 0, withProbe: temp !== null, capSec: REQUEST_MAX_SEC };
    return { action: 'start', reason: 'watch', temp };
  }

  /** A reading of the probe (only changes matter: a repeated value is ignored). */
  reading(now: UnixSeconds, temp: number): Decision | null {
    const same = this.probe?.temp === temp;
    this.probe = { ts: now, temp };
    const run = this.run;
    if (!run || same) return null;
    if (!run.withProbe) {
      // The probe came back during a timed run: it takes over from here.
      run.withProbe = true;
      run.prev = temp;
      return null;
    }
    run.ups = run.prev !== null && temp > run.prev ? run.ups + 1 : 0;
    run.prev = temp;
    if (run.ups >= this.rules.rises && now - run.start >= this.rules.minRunSec) return this.finish(now, 'rising', temp);
    return null;
  }

  /** The clock: the pump stops at the longest run (shorter without a probe). */
  tick(now: UnixSeconds): Decision | null {
    const run = this.run;
    if (!run) return null;
    const limit = Math.min(run.withProbe ? this.rules.maxSec : this.rules.fallbackSec, run.capSec);
    return now - run.start >= limit ? this.finish(now, 'max', this.pipeTemp(now)) : null;
  }

  /** The pump went off without a decision of ours (switched by hand, plug restarted): the run is over. */
  stoppedElsewhere(now: UnixSeconds): void {
    if (!this.run) return;
    this.run = null;
    this.lastStop = now;
    this.lastRunEnd = now;
  }

  /** The pump did not switch on: no run, but motion waits for the pause before trying again. */
  notStarted(now: UnixSeconds): void {
    this.run = null;
    this.lastStop = now;
  }

  /** A run that ended without this logic: before a restart of the app, or left on by it. */
  ranUntil(ts: UnixSeconds): void {
    this.lastRunEnd = Math.max(this.lastRunEnd, ts);
  }

  private finish(now: UnixSeconds, reason: StopReason, temp: number | null): Decision {
    const afterSec = now - this.run!.start;
    this.run = null;
    this.lastStop = now;
    this.lastRunEnd = now;
    return { action: 'stop', reason, temp, afterSec };
  }
}
