import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import type { Db } from '../store/db.ts';
import { insertEvent } from '../store/queries.ts';
import type { PowerStrip } from '../tuya/strip.ts';

/**
 * The "away" switch: an empty outlet of the power strip that a voice assistant turns on when the household
 * goes out and off when it is back. While it is on the radiator's routine does not heat. The strip's minute
 * readings carry it, so nothing more is asked of the strip.
 *
 * Forgotten on, it does not outlast the absence: motion in the bathroom a while after leaving means somebody
 * is back, and the outlet is switched off, so that the next "we are going out" is seen. Switching that one
 * outlet off is all this can write: PowerStrip.turnOffAway takes no other value. It exists only with
 * TUYA_STRIP_AWAY_OUTLET in the environment.
 */

/** Motion this soon after the switch goes on is still the household leaving. */
export const LEAVING_SEC = 15 * 60;
/** An "off" that does not go through is tried again after this. */
const RETRY_SEC = 5 * 60;
const META_KEY = 'away';

interface Stored {
  /** When the switch was seen on; null while it is off. */
  onSince: UnixSeconds | null;
  /** When the household was last told, or seen, to be back. */
  backTs: UnixSeconds | null;
}

export interface AwaySwitchDeps {
  db: Db;
  strip: Pick<PowerStrip, 'awayOn' | 'turnOffAway'>;
  lastMotion: () => UnixSeconds | null;
  log: Logger;
}

export class AwaySwitch {
  private readonly d: AwaySwitchDeps;
  /** Kept in the database: a new start of the app must not take an old absence for a new one. */
  private stored: Stored;
  private triedTs = -Infinity;
  private failing = false;

  constructor(deps: AwaySwitchDeps) {
    this.d = deps;
    const row = deps.db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string } | undefined;
    this.stored = row ? (JSON.parse(row.value) as Stored) : { onSince: null, backTs: null };
  }

  /** Since when the household has been out; null when it is at home, also with the switch still on. */
  outSince(): UnixSeconds | null {
    return this.motionBack() === null ? this.stored.onSince : null;
  }

  backTs(): UnixSeconds | null {
    return this.stored.backTs;
  }

  /** Every few seconds. While the strip does not answer, the last state seen holds: motion ends it all the same. */
  async check(now: UnixSeconds): Promise<void> {
    const on = this.d.strip.awayOn();
    if (on === null) return;
    const { onSince } = this.stored;
    if (!on) {
      if (onSince !== null) this.back(now, 'switch');
      return;
    }
    if (onSince === null) {
      this.save({ ...this.stored, onSince: now });
      this.d.log('info', 'household out');
      return;
    }
    const motion = this.motionBack();
    if (motion === null || now - this.triedTs < RETRY_SEC) return;
    this.triedTs = now;
    try {
      if (await this.d.strip.turnOffAway(now)) throw new Error('still on after the command');
      this.failing = false;
      this.back(motion, 'motion');
    } catch (err) {
      if (!this.failing) this.d.log('warn', 'away switch not switched off', { error: (err as Error).message });
      this.failing = true;
    }
  }

  /** Motion that says somebody is back; null without any. */
  private motionBack(): UnixSeconds | null {
    const { onSince } = this.stored;
    if (onSince === null) return null;
    const motion = this.d.lastMotion();
    return motion !== null && motion >= onSince + LEAVING_SEC ? motion : null;
  }

  private back(ts: UnixSeconds, how: 'switch' | 'motion'): void {
    insertEvent(this.d.db, 'away', this.stored.onSince!, { back: how }, ts);
    this.d.log('info', 'household back', { how, after: ts - this.stored.onSince! });
    this.triedTs = -Infinity;
    this.save({ onSince: null, backTs: ts });
  }

  private save(next: Stored): void {
    this.stored = next;
    this.d.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(META_KEY, JSON.stringify(next));
  }
}
