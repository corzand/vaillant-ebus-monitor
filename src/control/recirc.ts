import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import type { Notifier } from '../notify/notifier.ts';
import { RecircLogic, type Decision, type RequestSkip, type StartReason } from '../recirc/logic.ts';
import { loadSettings, rulesOf, saveSettings, type RecircSettings } from '../recirc/settings.ts';
import { pipeTemps } from '../recirc/store.ts';
import type { Db } from '../store/db.ts';
import { insertEvent, listEvents } from '../store/queries.ts';
import type { PlugReader } from '../tuya/reader.ts';
import { RECIRC_ON_W } from '../tuya/summary.ts';

/**
 * The hot-water recirculation routine: switches the recirculation pump's plug, and only that plug,
 * as src/recirc/logic.ts decides from bathroom motion and the pipe probe. The fourth write of the
 * app, approved by the user on 18 December 2026: the switch of the plug TUYA_RECIRC_*, or of the pump's
 * outlet on the power strip TUYA_STRIP_*.
 * It does nothing while the routine is off in the dashboard (the default); RECIRC_CONTROL=on in the
 * environment makes it available at all.
 * A run can also be asked from the watch (approved on 31 December 2026): the same pump, the same stops.
 */

const SWITCH_TRIES = 3;
const RETRY_MS = 2_000;
/** A pump that stays on after a stop command is tried again this often, and reported after this long. */
const STUCK_RETRY_SEC = 10;
const STUCK_MAIL_SEC = 120;
/** Avoided starts are recorded at most this often (motion repeats every few seconds while someone is there). */
const SKIP_EVENT_SEC = 30 * 60;
/** Without motion events from the bridge for this long, the user is told (the pump would never start). */
const MOTION_SILENT_SEC = 30 * 60;
/** A reading of the plug this recent says whether the pump is on without us. */
const READING_FRESH_SEC = 150;
/** Runs this long ago can still hold a request back (the longest pause is within an hour). */
const PAST_RUNS_SEC = 2 * 3600;

/** Why a run asked from the watch does not start: `off`, the routine is off in the dashboard. */
export type RequestBlock = RequestSkip | 'off' | 'stuck';
/** `failed`: the plug did not answer. */
export type RequestResult = RequestBlock | 'started' | 'failed';

export interface RecircControllerDeps {
  db: Db;
  /**
   * Switches the recirculation pump, the only thing this controller ever switches, and answers the state
   * reported (null: only acknowledged). Its plug or its outlet is fixed where this is built (src/main.ts).
   */
  switchPump: (on: boolean, now: UnixSeconds) => Promise<boolean | null>;
  /** Its reader: the power says whether the pump runs; commands wait for its readings. */
  reader: PlugReader;
  /** Whether the bridge's motion stream is open. */
  motionStreaming: () => boolean;
  notifier: Notifier;
  log: Logger;
  sleep?: (ms: number) => Promise<void>;
  now?: () => UnixSeconds;
}

interface Running {
  start: UnixSeconds;
  reason: StartReason;
  tempStart: number | null;
}

export class RecircController {
  private readonly d: RecircControllerDeps;
  private readonly sleep: (ms: number) => Promise<void>;
  readonly logic: RecircLogic;
  private settings: RecircSettings;
  private run: Running | null = null;
  /** A stop that did not take: tried again until the pump is off. */
  private stuckSince: UnixSeconds | null = null;
  private lastStuckTry = -Infinity;
  private stuckMailed = false;
  private lastSkipEvent = -Infinity;
  private noProbeMailed = false;
  private motionSilentSince: UnixSeconds | null = null;
  private motionMailed = false;
  private busy: Promise<void> = Promise.resolve();
  /** The first reading of the plug since the app started has been checked. */
  private checkedAtStart = false;
  /** A start the plug did not confirm: the pump may be on all the same, the next reading tells. */
  private unsureSince: UnixSeconds | null = null;

  constructor(deps: RecircControllerDeps) {
    this.d = deps;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.settings = loadSettings(deps.db);
    this.logic = new RecircLogic(rulesOf(this.settings));
    // The pipe as last stored: after a restart the probe may stay silent up to an hour, and the routine
    // must not take that for a probe gone quiet.
    const now = (deps.now ?? (() => Math.floor(Date.now() / 1000)))();
    const last = pipeTemps(deps.db, now - this.settings.probeStaleSec, now + 1).at(-1);
    if (last) this.logic.reading(last.ts, last.temp);
    for (const e of listEvents(deps.db, now - PAST_RUNS_SEC, now + 1, ['recirc_auto'])) this.logic.ranUntil(e.tsEnd ?? e.ts);
  }

  /** At shutdown: a run of ours is ended, so that the pump never stays on without us. */
  async shutdown(now: UnixSeconds): Promise<void> {
    if (this.run) await this.serial(() => this.stop(now, 'app', this.logic.pipeTemp(now)));
  }

  getSettings(): RecircSettings {
    return this.settings;
  }

  /** New settings from the dashboard; turning the routine off ends a run under way. */
  async update(next: RecircSettings, now: UnixSeconds): Promise<void> {
    saveSettings(this.d.db, next, now);
    this.settings = next;
    this.logic.setRules(rulesOf(next));
    if (!next.enabled && this.run) {
      this.logic.stoppedElsewhere(now);
      await this.serial(() => this.stop(now, 'disattivata', this.logic.pipeTemp(now)));
    }
  }

  motion(now: UnixSeconds): Promise<void> {
    if (!this.settings.enabled) return Promise.resolve();
    return this.serial(() => this.act(now, this.logic.motion(now)));
  }

  /** Whether a run could be asked now: why not (null: it could), and how long the pause still lasts. */
  requestState(now: UnixSeconds): { block: RequestBlock | null; waitSec: number } {
    return { block: this.requestBlock(now), waitSec: this.logic.requestWait(now) };
  }

  /** Hot water asked by a person, from the watch: one run, ended as those of motion. */
  async request(now: UnixSeconds): Promise<RequestResult> {
    let result: RequestResult = 'failed';
    await this.serial(async () => {
      const block = this.requestBlock(now);
      if (block) {
        result = block;
        return;
      }
      await this.act(now, this.logic.request(now));
      if (this.run) result = 'started';
    });
    this.d.log('info', 'hot water asked from the watch', { result });
    return result;
  }

  /** Ends a run asked from the watch, and only that: the routine's own end by themselves. */
  async halt(now: UnixSeconds): Promise<'stopped' | 'not_running' | 'stuck'> {
    let result: 'stopped' | 'not_running' | 'stuck' = 'stuck';
    await this.serial(async () => {
      if (this.run?.reason !== 'watch') {
        result = 'not_running';
        return;
      }
      this.logic.stoppedElsewhere(now);
      await this.stop(now, 'watch', this.logic.pipeTemp(now));
      if (this.stuckSince === null) result = 'stopped';
    });
    this.d.log('info', 'recirculation stopped from the watch', { result });
    return result;
  }

  private requestBlock(now: UnixSeconds): RequestBlock | null {
    if (!this.settings.enabled) return 'off';
    if (this.stuckSince !== null) return 'stuck';
    const skip = this.logic.requestSkip(now);
    if (skip) return skip;
    // On without us: switched on by hand.
    const { lastReading, lastReadingTs } = this.d.reader.status();
    return lastReading && lastReadingTs !== null && now - lastReadingTs <= READING_FRESH_SEC && lastReading.powerW >= RECIRC_ON_W ? 'running' : null;
  }

  /** Every reading of the probe goes to the logic, also with the routine off: it must know the pipe when turned on. */
  reading(now: UnixSeconds, temp: number): Promise<void> {
    const decision = this.logic.reading(now, temp);
    if (this.noProbeMailed) {
      this.noProbeMailed = false;
      this.d.log('info', 'recirculation probe answering again');
    }
    return this.settings.enabled ? this.serial(() => this.act(now, decision)) : Promise.resolve();
  }

  /** Every few seconds: the longest run, a pump switched off elsewhere, a stop to try again, the bridge. */
  tick(now: UnixSeconds): Promise<void> {
    return this.serial(async () => {
      const power = this.d.reader.status();
      if (!this.checkedAtStart && power.lastReading) {
        // A pump left on when the app stopped (its run was lost) is switched off at the first reading;
        // not one of ours, started before the plug's first reading came.
        this.checkedAtStart = true;
        if (this.settings.enabled && !this.run && power.lastReading.powerW >= RECIRC_ON_W) {
          this.logic.ranUntil(now);
          await this.switchOff(now, 'avvio dell\'app');
        }
      }
      if (this.unsureSince !== null && power.lastReading && power.lastReadingTs !== null && power.lastReadingTs > this.unsureSince + 30) {
        // The command had gone through without an answer: nobody else would switch this pump off.
        this.unsureSince = null;
        if (this.settings.enabled && !this.run && power.lastReading.powerW >= RECIRC_ON_W) {
          this.logic.ranUntil(now);
          await this.switchOff(now, 'avvio senza risposta');
        }
      }
      await this.act(now, this.logic.tick(now));
      if (this.run && power.lastReadingTs !== null && power.lastReadingTs > this.run.start + 30 && (power.lastReading?.powerW ?? 0) < RECIRC_ON_W) {
        // Off without us (by hand, or the plug lost power): the run is over.
        this.record(now, 'altrove', this.logic.pipeTemp(now));
        this.logic.stoppedElsewhere(now);
        this.run = null;
      }
      if (this.stuckSince !== null && now - this.lastStuckTry >= STUCK_RETRY_SEC) await this.switchOff(now, 'nuovo tentativo');
      this.watchMotion(now);
    });
  }

  status(now: UnixSeconds) {
    return {
      enabled: this.settings.enabled,
      running: this.run ? { ...this.run, sec: now - this.run.start } : null,
      pipeTemp: this.logic.pipeTemp(now),
      stuck: this.stuckSince !== null,
    };
  }

  private serial(fn: () => Promise<void>): Promise<void> {
    const next = this.busy.then(fn, fn);
    this.busy = next.catch((err: Error) => this.d.log('error', 'recirculation control failed', { error: err.message }));
    return this.busy;
  }

  private async act(now: UnixSeconds, decision: Decision | null): Promise<void> {
    if (!decision) return;
    if (decision.action === 'start') await this.start(now, decision.reason, decision.temp);
    else if (decision.action === 'stop') await this.stop(now, decision.reason, decision.temp);
    else if (decision.action === 'skip' && decision.reason === 'warm' && now - this.lastSkipEvent >= SKIP_EVENT_SEC) {
      this.lastSkipEvent = now;
      insertEvent(this.d.db, 'recirc_skip', now, { temp: decision.temp, below: this.settings.startBelow });
    }
  }

  private async start(now: UnixSeconds, reason: StartReason, temp: number | null): Promise<void> {
    if (await this.command(true, now)) {
      this.run = { start: now, reason, tempStart: temp };
      // The pump is ours from here: nothing left on to find at the first reading.
      this.checkedAtStart = true;
      this.unsureSince = null;
      this.d.log('info', 'recirculation pump on', { reason, temp });
      if (reason === 'no_probe' && !this.noProbeMailed) {
        this.noProbeMailed = true;
        await this.d.notifier.send(
          'ricircolo: la sonda del tubo non risponde',
          'La sonda sul tubo dell\'acqua calda non manda letture da più di un\'ora: il ricircolo parte a tempo, come la vecchia routine, finché non torna.\nControlla la batteria della sonda e Zigbee2MQTT sul Pi.',
        );
      }
    } else {
      // Not switched on: the logic forgets the run; motion tries again after the pause, so that a plug
      // that does not answer is not asked at every motion.
      this.logic.notStarted(now);
      this.unsureSince = now;
      this.d.log('warn', 'recirculation pump not switched on', {});
    }
  }

  /** `why`: rising, max (the logic's), or app, disattivata, watch (ours). */
  private async stop(now: UnixSeconds, why: string, temp: number | null): Promise<void> {
    if (this.run) this.record(now, why, temp);
    this.run = null;
    await this.switchOff(now, why);
  }

  private async switchOff(now: UnixSeconds, why: string): Promise<void> {
    this.lastStuckTry = now;
    if (await this.command(false, now)) {
      if (this.stuckSince !== null) this.d.log('info', 'recirculation pump finally off', { after: now - this.stuckSince });
      this.stuckSince = null;
      this.stuckMailed = false;
      return;
    }
    this.stuckSince ??= now;
    this.d.log('error', 'recirculation pump not switched off', { why });
    if (!this.stuckMailed && now - this.stuckSince >= STUCK_MAIL_SEC) {
      this.stuckMailed = true;
      await this.d.notifier.send(
        'ricircolo: la pompa non si spegne',
        `La routine ha provato a spegnere la pompa di ricircolo dalle ${new Date(this.stuckSince * 1000).toLocaleTimeString('it-IT', { timeZone: 'Europe/Rome' })} e la presa non risponde.\nSpegnila dall'app della presa; il Pi continua a provare.`,
      );
    }
  }

  /** One switch command, tried a few times, with the plug to itself. */
  private async command(on: boolean, now: UnixSeconds): Promise<boolean> {
    for (let i = 0; i < SWITCH_TRIES; i++) {
      try {
        const state = await this.d.reader.exclusive(() => this.d.switchPump(on, now));
        if (state === null || state === on) return true;
      } catch (err) {
        if (i === SWITCH_TRIES - 1) this.d.log('warn', 'recirculation plug command failed', { on, error: (err as Error).message });
      }
      if (i < SWITCH_TRIES - 1) await this.sleep(RETRY_MS);
    }
    return false;
  }

  private record(now: UnixSeconds, stop: string, tempStop: number | null): void {
    const run = this.run!;
    insertEvent(this.d.db, 'recirc_auto', run.start, { start: run.reason, stop, tempStart: run.tempStart, tempStop }, now);
    this.d.log('info', 'recirculation pump off', { stop, after: now - run.start, tempStop });
  }

  private watchMotion(now: UnixSeconds): void {
    if (!this.settings.enabled) return;
    if (this.d.motionStreaming()) {
      if (this.motionMailed) this.d.log('info', 'hue motion stream back');
      this.motionSilentSince = null;
      this.motionMailed = false;
      return;
    }
    this.motionSilentSince ??= now;
    if (!this.motionMailed && now - this.motionSilentSince >= MOTION_SILENT_SEC) {
      this.motionMailed = true;
      void this.d.notifier.send(
        'ricircolo: il sensore di movimento non arriva',
        'Il Pi non riceve i movimenti dal Bridge Hue da mezz\'ora: la routine del ricircolo non può partire.\nSe serve, riaccendi la vecchia automazione finché non torna.',
      );
    }
  }
}
