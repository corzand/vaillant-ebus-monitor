import type { UnixSeconds } from '../analytics/types.ts';
import type { BathTempStatus } from '../hue/temperature.ts';
import type { Logger } from '../log.ts';
import { formatTime } from '../monitor/heartbeat.ts';
import type { Notifier } from '../notify/notifier.ts';
import { RadiatorLogic, windowAt, type IdleReason, type StartReason } from '../radiator/logic.ts';
import { loadSettings, saveSettings, type RadiatorSettings } from '../radiator/settings.ts';
import { ON_TIMER_SEC } from '../shelly/switch.ts';
import type { Db } from '../store/db.ts';
import { insertEvent } from '../store/queries.ts';
import type { PlugReader } from '../tuya/reader.ts';
import { RADIATOR_ON_W } from '../tuya/summary.ts';
import type { AwaySwitch } from './away.ts';

/**
 * The electric radiator's routine: switches its Shelly, and only that Shelly, as src/radiator/logic.ts
 * decides. It does nothing while the routine is off in the dashboard (the default); RADIATOR_CONTROL=on
 * in the environment makes it available at all.
 *
 * Whatever happens to the app, the radiator goes off: every "on" carries a timer the Shelly runs by itself
 * (src/shelly/switch.ts), renewed here only while the room is cold and its thermometer answers, and never for
 * more than MAX_RUN_SEC in a row. The radiator's own thermostat is not relied on: one was seen heating on,
 * well above its setting.
 */

/** The timer is renewed this long after the last time. */
const RENEW_SEC = 5 * 60;
const RETRY_SEC = 60;
/** The bridge is asked every minute: a value older than this is not the room's temperature now. */
const TEMP_FRESH_SEC = 5 * 60;
/** Heating with a temperature that has not moved for this long: the sensor is stuck. */
const FROZEN_SEC = 45 * 60;
/** On for this long without drawing power (its thermostat works in cycles of 10 minutes): the user is told. */
const COLD_SEC = 20 * 60;
/**
 * The longest run. A room still below the target by then has a thermometer in the wrong place, or fallen, or an
 * open window: the radiator stays off for the rest of the window and the user is told.
 */
export const MAX_RUN_SEC = 90 * 60;
const NO_TEMP_MAIL_SEC = 30 * 60;
const COMMAND_MAIL_SEC = 10 * 60;
const COLD_MAIL_EVERY_SEC = 24 * 3600;

/** Why "heat now" asked from the watch does not start: `off`, the routine is off; `long`, it was stopped after MAX_RUN_SEC. */
export type RadiatorBlock = 'off' | 'running' | 'long' | 'no_temp' | 'warm';
/** `failed`: the Shelly did not answer. */
export type RadiatorRequest = RadiatorBlock | 'started' | 'failed';

export interface RadiatorControllerDeps {
  db: Db;
  /** Switches on for ON_TIMER_SEC, or renews that; answers the seconds left. Fixed where this is built (src/main.ts). */
  on: () => Promise<number>;
  off: () => Promise<void>;
  /** The relay as it is now. */
  isOn: () => Promise<boolean>;
  /** Its reader: the relay and the power, once a minute; commands wait for its readings. */
  reader: Pick<PlugReader, 'status' | 'exclusive'>;
  room: () => BathTempStatus;
  lastMotion: () => UnixSeconds | null;
  /** The "away" switch; unset = there is none. */
  away?: Pick<AwaySwitch, 'outSince' | 'backTs'>;
  notifier: Notifier;
  log: Logger;
  clock?: () => UnixSeconds;
}

interface Running {
  start: UnixSeconds;
  reason: StartReason;
  tempStart: number;
  /** When the Shelly's timer runs out. */
  onUntil: UnixSeconds;
  /** Last command taken, and last one tried. */
  commandTs: UnixSeconds;
  triedTs: UnixSeconds;
  lastHeat: UnixSeconds;
}

export class RadiatorController {
  private readonly d: RadiatorControllerDeps;
  private readonly clock: () => UnixSeconds;
  private readonly logic: RadiatorLogic;
  private settings: RadiatorSettings;
  private run: Running | null = null;
  /** An "off" not confirmed yet: tried again at every tick. */
  private offPending = false;
  /** A radiator left on by hand is switched off once: when the routine is turned on, when a window ends and when the household goes out. */
  private takeOver = false;
  private lastOff: UnixSeconds = 0;
  private wasOpen = false;
  private wasOut = false;
  /** `changedTs` of a temperature found stuck: not trusted until it changes. */
  private frozenAt: UnixSeconds | null = null;
  private idle: IdleReason | null = null;
  private noTempSince: UnixSeconds | null = null;
  private failingSince: UnixSeconds | null = null;
  private readonly mailed = { noTemp: false, command: false, cold: -Infinity };
  private busy: Promise<void> = Promise.resolve();

  constructor(deps: RadiatorControllerDeps) {
    this.d = deps;
    this.clock = deps.clock ?? (() => Math.floor(Date.now() / 1000));
    this.settings = loadSettings(deps.db);
    this.logic = new RadiatorLogic(this.settings);
  }

  getSettings(): RadiatorSettings {
    return this.settings;
  }

  /** New settings from the dashboard. Turning the routine off switches off what it had switched on. */
  update(next: RadiatorSettings, now: UnixSeconds): Promise<void> {
    return this.serial(async () => {
      const before = this.settings;
      saveSettings(this.d.db, next, now);
      this.settings = next;
      this.logic.setRules(next);
      if (next.enabled && !before.enabled) this.takeOver = true;
      if (!next.enabled) {
        this.logic.cancelBoost();
        this.takeOver = false;
        this.wasOpen = false;
        this.idle = null;
        if (this.run) await this.stop(now, 'disattivata');
      }
      await this.step(now);
    });
  }

  /** "Heat now" for some minutes, up to the target; 0 ends it. */
  boost(minutes: number, now: UnixSeconds): Promise<void> {
    return this.serial(async () => {
      if (minutes > 0) this.logic.boost(now + minutes * 60);
      else this.logic.cancelBoost();
      await this.step(now);
    });
  }

  /** Whether "heat now" could be asked from the watch: why not (null: it could), and the last "off" of ours. */
  requestState(now: UnixSeconds): { block: RadiatorBlock | null; offTs: UnixSeconds | null } {
    return { block: this.requestBlock(now), offTs: this.lastOff || null };
  }

  /** "Heat now" from the watch: as `boost`, but it tells how it went, and leaves nothing to start later when it did not. */
  async request(minutes: number, now: UnixSeconds): Promise<RadiatorRequest> {
    let result: RadiatorRequest = 'failed';
    await this.serial(async () => {
      const block = this.requestBlock(now);
      if (block) {
        result = block;
        return;
      }
      this.logic.boost(now + minutes * 60);
      await this.step(now);
      if (this.run) result = 'started';
      else this.logic.cancelBoost();
    });
    this.d.log('info', 'heat asked from the watch', { result });
    return result;
  }

  /**
   * Ends a "heat now" from the watch. In a window the routine would go on heating by itself: as when switched
   * off by hand, the radiator stays off until the next one.
   */
  async halt(now: UnixSeconds): Promise<'stopped' | 'not_running' | 'failed'> {
    let result: 'stopped' | 'not_running' | 'failed' = 'failed';
    await this.serial(async () => {
      if (this.logic.boostUntil(now) === null) {
        result = 'not_running';
        return;
      }
      if (this.run) await this.stop(now, 'watch');
      this.logic.hold(now, 'by_hand');
      await this.step(now);
      if (!this.offPending) result = 'stopped';
    });
    this.d.log('info', 'radiator stopped from the watch', { result });
    return result;
  }

  private requestBlock(now: UnixSeconds): RadiatorBlock | null {
    if (!this.settings.enabled) return 'off';
    if (this.run) return 'running';
    // The thermometer is in doubt: a person looks first.
    if (this.idle === 'long') return 'long';
    const temp = this.temperature(now);
    if (temp === null) return 'no_temp';
    return temp >= this.settings.target ? 'warm' : null;
  }

  /** Every few seconds. */
  tick(now: UnixSeconds): Promise<void> {
    return this.serial(() => this.step(now));
  }

  /** At shutdown the run is only recorded: a restart takes seconds, and without the app the Shelly's timer ends it. */
  async shutdown(now: UnixSeconds): Promise<void> {
    await this.busy;
    if (this.run) this.record(now, 'app');
    this.run = null;
  }

  status(now: UnixSeconds) {
    const window = windowAt(this.settings, now);
    return {
      enabled: this.settings.enabled,
      running: this.run ? { start: this.run.start, reason: this.run.reason, tempStart: this.run.tempStart, sec: now - this.run.start } : null,
      /** Why it does not heat; null while it heats or the routine is off. */
      idle: this.idle,
      window: window ? { fromMin: window.fromMin, toMin: window.toMin, ahead: window.ahead } : null,
      boostUntil: this.logic.boostUntil(now),
      temp: this.temperature(now),
      lastMotion: this.d.lastMotion(),
      /** Since when the household has been out, as told by the "away" switch; null when it is in. */
      outSince: this.d.away?.outSince() ?? null,
      failing: this.failingSince !== null,
    };
  }

  private serial(fn: () => Promise<void>): Promise<void> {
    const next = this.busy.then(fn);
    this.busy = next.catch((err: Error) => this.d.log('error', 'radiator control failed', { error: err.message }));
    return this.busy;
  }

  private async step(now: UnixSeconds): Promise<void> {
    if (this.offPending) await this.switchOff(now);
    if (!this.settings.enabled) return;
    this.followRelay(now);
    this.checkFrozen(now);
    if (this.run && now - this.run.start >= MAX_RUN_SEC) await this.stopLong(now);
    const temp = this.temperature(now);
    const out = (this.d.away?.outSince() ?? null) !== null;
    if (out && !this.wasOut) {
      this.logic.cancelBoost();
      this.takeOver = true;
    }
    this.wasOut = out;
    const decision = this.logic.decide(now, { temp, lastMotion: this.lastSeen(), out });
    this.idle = decision.heat ? null : decision.reason;
    if (decision.heat) {
      if (!this.run) await this.start(now, decision.reason, temp!);
      else await this.renew(now);
    } else if (this.run) await this.stop(now, decision.reason);

    const open = windowAt(this.settings, now) !== null || this.logic.boostUntil(now) !== null;
    if (this.wasOpen && !open) this.takeOver = true;
    this.wasOpen = open;
    if (this.takeOver) await this.takeOverRelay(now);
    await this.watch(now, temp);
  }

  /** When somebody was last at home: seen in the bathroom, or said to be back. */
  private lastSeen(): UnixSeconds | null {
    const motion = this.d.lastMotion();
    const back = this.d.away?.backTs() ?? null;
    return motion === null || back === null ? (motion ?? back) : Math.max(motion, back);
  }

  private temperature(now: UnixSeconds): number | null {
    const s = this.d.room();
    if (s.lastTemp === null || s.lastTs === null || now - s.lastTs > TEMP_FRESH_SEC) return null;
    return this.frozenAt !== null && s.changedTs === this.frozenAt ? null : s.lastTemp;
  }

  private checkFrozen(now: UnixSeconds): void {
    const { changedTs } = this.d.room();
    if (this.frozenAt !== null && changedTs !== this.frozenAt) this.frozenAt = null;
    if (this.run && changedTs !== null && this.frozenAt === null && now - Math.max(changedTs, this.run.start) > FROZEN_SEC) {
      this.frozenAt = changedTs;
      this.d.log('warn', 'bathroom temperature stuck while heating', { changedTs });
    }
  }

  /** What the minute readings say of a run of ours: switched off by hand, heating or not. */
  private followRelay(now: UnixSeconds): void {
    const run = this.run;
    const { lastReading, lastReadingTs } = this.d.reader.status();
    if (!run || !lastReading || lastReadingTs === null) return;
    if (lastReading.powerW >= RADIATOR_ON_W) run.lastHeat = Math.max(run.lastHeat, lastReadingTs);
    if (lastReading.on === false && lastReadingTs > run.commandTs + 2 && lastReadingTs < run.onUntil - 5) this.byHand(now);
  }

  private byHand(now: UnixSeconds): void {
    this.record(now, 'altrove');
    this.run = null;
    this.logic.hold(now, 'by_hand');
    this.idle = 'by_hand';
  }

  private async start(now: UnixSeconds, reason: StartReason, temp: number): Promise<void> {
    const left = await this.command(now, this.d.on);
    const at = Math.max(now, this.clock());
    if (left === null) {
      // It may be on all the same (an answer lost): off, and again after the pause.
      this.offPending = true;
      this.logic.stopped(now);
      return;
    }
    this.takeOver = false;
    this.offPending = false;
    this.logic.started();
    this.run = { start: now, reason, tempStart: temp, onUntil: at + left, commandTs: at, triedTs: at, lastHeat: now };
    this.d.log('info', 'radiator on', { reason, temp });
  }

  private async renew(now: UnixSeconds): Promise<void> {
    const run = this.run!;
    if (now >= run.onUntil) {
      // Never renewed in time: the Shelly has switched itself off.
      this.record(now, 'timer');
      this.run = null;
      this.logic.stopped(now);
      return;
    }
    if (run.onUntil - now > ON_TIMER_SEC - RENEW_SEC || now - run.triedTs < RETRY_SEC) return;
    run.triedTs = now;
    // Asked first: a radiator just switched off by hand must not be switched on again.
    const left = await this.command(now, async () => ((await this.d.isOn()) ? this.d.on() : 0));
    if (left === null) return;
    if (left === 0) return this.byHand(now);
    run.commandTs = Math.max(now, this.clock());
    run.onUntil = run.commandTs + left;
  }

  /** `why`: one of the logic's reasons, or disattivata (ours). */
  private async stop(now: UnixSeconds, why: string): Promise<void> {
    this.record(now, why);
    this.run = null;
    this.logic.stopped(now);
    await this.switchOff(now);
  }

  private async stopLong(now: UnixSeconds): Promise<void> {
    const { start, tempStart } = this.run!;
    const degrees = (t: number | null) => (t === null ? '—' : `${t.toLocaleString('it-IT', { maximumFractionDigits: 1 })} °C`);
    await this.stop(now, 'long');
    this.logic.hold(now, 'long');
    await this.d.notifier.send(
      'termosifone: spento dopo 90 minuti',
      `Il termosifone scaldava dalle ${formatTime(start)} e il bagno non è arrivato a ${degrees(this.settings.target)}: da ${degrees(tempStart)} a ${degrees(this.d.room().lastTemp)}. L'ho spento fino alla prossima fascia.\nControlla che il sensore Hue sia al suo posto, lontano da finestre e correnti d'aria, e che la finestra sia chiusa.`,
    );
  }

  private async switchOff(now: UnixSeconds): Promise<void> {
    this.offPending = (await this.command(now, () => this.d.off().then(() => 0))) === null;
    if (!this.offPending) this.lastOff = Math.max(now, this.clock());
  }

  private async takeOverRelay(now: UnixSeconds): Promise<void> {
    const { lastReading, lastReadingTs } = this.d.reader.status();
    if (this.run) this.takeOver = false;
    // A reading from before our own "off" says nothing.
    if (this.run || lastReadingTs === null || lastReadingTs <= this.lastOff + 2) return;
    if (lastReading?.on === false) this.takeOver = false;
    else if (lastReading?.on === true) {
      await this.switchOff(now);
      this.takeOver = false;
      this.d.log('info', 'radiator left on by hand switched off');
    }
  }

  /** One command, with the Shelly to itself; null when it fails (logged once until one goes through). */
  private async command(now: UnixSeconds, fn: () => Promise<number>): Promise<number | null> {
    try {
      const result = await this.d.reader.exclusive(fn);
      if (this.failingSince !== null) this.d.log('info', 'radiator commands go through again', { after: now - this.failingSince });
      this.failingSince = null;
      this.mailed.command = false;
      return result;
    } catch (err) {
      if (this.failingSince === null) this.d.log('warn', 'radiator command failed', { error: (err as Error).message });
      this.failingSince ??= now;
      return null;
    }
  }

  private record(now: UnixSeconds, stop: string): void {
    const run = this.run!;
    const tempStop = this.d.room().lastTemp;
    insertEvent(this.d.db, 'radiator_auto', run.start, { start: run.reason, stop, tempStart: run.tempStart, tempStop }, now);
    this.d.log('info', 'radiator off', { stop, after: now - run.start, tempStop });
  }

  /** Emails for what a person has to look at, each once until it is over. */
  private async watch(now: UnixSeconds, temp: number | null): Promise<void> {
    if (temp !== null) {
      this.noTempSince = null;
      this.mailed.noTemp = false;
    } else if (this.idle === 'no_temp') {
      this.noTempSince ??= now;
      if (!this.mailed.noTemp && now - this.noTempSince >= NO_TEMP_MAIL_SEC) {
        this.mailed.noTemp = true;
        await this.d.notifier.send(
          'termosifone: manca la temperatura del bagno',
          `Il sensore Hue del bagno non dà una temperatura valida dalle ${formatTime(this.noTempSince)}: la routine tiene spento il termosifone finché non torna.\nControlla la pila del sensore e il Bridge Hue.`,
        );
      }
    }
    if (this.failingSince !== null && !this.mailed.command && now - this.failingSince >= COMMAND_MAIL_SEC) {
      this.mailed.command = true;
      await this.d.notifier.send(
        'termosifone: lo Shelly non esegue i comandi',
        `Dalle ${formatTime(this.failingSince)} lo Shelly del termosifone non risponde ai comandi della routine.\nSe era acceso, si spegne da solo entro ${ON_TIMER_SEC / 60} minuti dall'ultimo comando riuscito. Il Pi continua a provare.`,
      );
    }
    const run = this.run;
    if (run && this.d.reader.status().failuresInARow === 0 && now - run.lastHeat >= COLD_SEC && now - this.mailed.cold >= COLD_MAIL_EVERY_SEC) {
      this.mailed.cold = now;
      await this.d.notifier.send(
        'termosifone: acceso ma non scalda',
        `La routine ha acceso il termosifone alle ${formatTime(run.start)}, ma non assorbe corrente da ${COLD_SEC / 60} minuti.\nControlla che la centralina sul radiatore sia accesa e che il suo termostato sia impostato sopra ${this.settings.target.toLocaleString('it-IT')} °C.`,
      );
    }
  }
}
