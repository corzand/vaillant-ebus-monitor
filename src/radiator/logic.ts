import { homeOffsetSec } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { isHoliday } from '../tariff/bands.ts';

/**
 * When the electric radiator of the bathroom should heat: hours of the day, the room's temperature with
 * a hysteresis, and whether somebody is at home, from the motion seen in the bathroom. Pure: it is told
 * the time and the readings and answers what to do; the controller (src/control/radiator.ts) switches.
 */

export interface HeatingWindow {
  /** Minutes of the day, home's local time, `fromMin` before `toMin`. */
  fromMin: number;
  toMin: number;
  /**
   * True: heats ahead, so that the room is warm when people get up; only a long absence stops it.
   * False: heats only once somebody has been in the bathroom lately, as in the evening before people are back.
   */
  ahead: boolean;
}

export interface RadiatorRules {
  /** The radiator stops at this temperature (°C)… */
  target: number;
  /** …and starts again this much below it. */
  hysteresis: number;
  /** Monday to Friday, national holidays aside. */
  workdays: HeatingWindow[];
  /** Saturdays, Sundays and national holidays. */
  holidays: HeatingWindow[];
  /** Nobody in the bathroom for this long: nobody at home, no window heats. */
  awaySec: number;
  /** In the windows that do not heat ahead, somebody was in the bathroom within this. */
  presentSec: number;
}

/** After a stop, no new start before this: the sensor sends a value every few minutes. */
export const MIN_PAUSE_SEC = 5 * 60;

export interface Inputs {
  /** The room's temperature; null when it cannot be trusted. */
  temp: number | null;
  lastMotion: UnixSeconds | null;
  /** The household said it is out (src/control/away.ts). */
  out: boolean;
}

export type StartReason = 'window' | 'boost';
/** Why the radiator does not heat: 'out' was said by somebody, 'away' and 'nobody' come from the motion. */
export type IdleReason = 'hours' | 'warm' | 'out' | 'away' | 'nobody' | 'no_temp' | 'pause' | Hold;
/** Left off for the rest of the window: switched off by hand, or on for too long without reaching the target. */
export type Hold = 'by_hand' | 'long';

export type Decision = { heat: true; reason: StartReason } | { heat: false; reason: IdleReason };

export interface OpenWindow extends HeatingWindow {
  end: UnixSeconds;
}

const localTime = (ts: UnixSeconds) => new Date((ts + homeOffsetSec(ts)) * 1000);

/** Saturday, Sunday or a national holiday. */
export function isRestDay(ts: UnixSeconds): boolean {
  const d = localTime(ts);
  return d.getUTCDay() === 0 || d.getUTCDay() === 6 || isHoliday(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** The window `ts` falls in, with its end; null outside the hours. */
export function windowAt(rules: Pick<RadiatorRules, 'workdays' | 'holidays'>, ts: UnixSeconds): OpenWindow | null {
  const d = localTime(ts);
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  const window = (isRestDay(ts) ? rules.holidays : rules.workdays).find((w) => minute >= w.fromMin && minute < w.toMin);
  return window ? { ...window, end: ts + (window.toMin - minute) * 60 - d.getUTCSeconds() } : null;
}

export class RadiatorLogic {
  private current: RadiatorRules;
  private heating = false;
  private lastStop = -Infinity;
  private boostEnd = -Infinity;
  /** Left off until then, and why. */
  private heldUntil = -Infinity;
  private held: Hold = 'by_hand';

  constructor(rules: RadiatorRules) {
    this.current = rules;
  }

  get rules(): RadiatorRules {
    return this.current;
  }

  setRules(rules: RadiatorRules): void {
    this.current = rules;
  }

  boostUntil(now: UnixSeconds): UnixSeconds | null {
    return this.boostEnd > now ? this.boostEnd : null;
  }

  /** "Heat now": up to the target until `end`, whatever the hours and whoever is at home. */
  boost(end: UnixSeconds): void {
    this.boostEnd = end;
    this.heldUntil = -Infinity;
    // Asked by a person: no pause to wait for.
    this.lastStop = -Infinity;
  }

  cancelBoost(): void {
    this.boostEnd = -Infinity;
  }

  /** The radiator is off and stays so for the rest of the window, or of the "heat now". */
  hold(now: UnixSeconds, why: Hold): void {
    this.held = why;
    this.heldUntil = Math.max(windowAt(this.current, now)?.end ?? now, now + MIN_PAUSE_SEC);
    this.boostEnd = -Infinity;
    this.stopped(now);
  }

  /** The radiator is off: the next start waits for the pause. */
  stopped(now: UnixSeconds): void {
    this.heating = false;
    this.lastStop = now;
  }

  started(): void {
    this.heating = true;
  }

  decide(now: UnixSeconds, { temp, lastMotion, out }: Inputs): Decision {
    const boost = this.boostEnd > now;
    const window = windowAt(this.current, now);
    const no = (reason: IdleReason): Decision => ({ heat: false, reason });
    if (!boost) {
      if (out) return no('out');
      if (!window) return no('hours');
      if (now < this.heldUntil) return no(this.held);
      const quietSec = lastMotion === null ? Infinity : now - lastMotion;
      if (quietSec >= this.current.awaySec) return no('away');
      if (!window.ahead && quietSec >= this.current.presentSec) return no('nobody');
    }
    if (temp === null) return no('no_temp');
    // Heating goes on up to the target; a start waits for the lower threshold, unless a person asked for it.
    const limit = this.heating || boost ? this.current.target : this.current.target - this.current.hysteresis;
    if (temp >= limit) return no('warm');
    if (!this.heating && now - this.lastStop < MIN_PAUSE_SEC) return no('pause');
    return { heat: true, reason: boost ? 'boost' : 'window' };
  }
}
