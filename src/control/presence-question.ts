import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import { windowAt } from '../radiator/logic.ts';
import type { Db } from '../store/db.ts';
import { insertEvent } from '../store/queries.ts';
import type { AwaySwitch } from './away.ts';
import type { RadiatorController } from './radiator.ts';

/**
 * "Are you at home?": asked when the radiator's routine is heating and nobody has been in the bathroom for an
 * hour. The sensor is only there, so an hour without motion does not mean that nobody is at home: a person
 * says it. The watch shows the question (src/web/watch.ts); the answers are its "back home" and "going out"
 * (src/web/watch-commands.ts). Without an answer everything goes on as before.
 *
 * At most once in each window of the routine. It switches nothing. It exists only with PRESENCE_QUESTION=on
 * in the environment, and needs the "away" switch.
 */

/** Without motion for this long, and no sooner than this after the window opened. */
export const QUIET_SEC = 3600;
const META_KEY = 'presence_question';

interface Asked {
  ts: UnixSeconds;
  /** The window it was asked in: one question in each. */
  windowEnd: UnixSeconds;
}

export interface PresenceQuestionDeps {
  db: Db;
  radiator: Pick<RadiatorController, 'status' | 'getSettings'>;
  away: Pick<AwaySwitch, 'outSince' | 'backTs'>;
  lastMotion: () => UnixSeconds | null;
  log: Logger;
}

export class PresenceQuestion {
  private readonly d: PresenceQuestionDeps;
  /** Kept in the database: a new start of the app must not ask again. */
  private asked: Asked | null;

  constructor(deps: PresenceQuestionDeps) {
    this.d = deps;
    const row = deps.db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string } | undefined;
    this.asked = row ? (JSON.parse(row.value) as Asked) : null;
  }

  /** The question still without an answer, and when somebody was last seen; null when there is none. */
  pending(now: UnixSeconds): { ts: UnixSeconds; lastSeen: UnixSeconds | null } | null {
    if (!this.asked || now >= this.asked.windowEnd || this.d.away.outSince() !== null) return null;
    const lastSeen = this.lastSeen();
    // Somebody came by, or answered.
    if (lastSeen !== null && lastSeen >= this.asked.ts) return null;
    return { ts: this.asked.ts, lastSeen };
  }

  /** After each look of the radiator's routine. */
  tick(now: UnixSeconds): void {
    const window = windowAt(this.d.radiator.getSettings(), now);
    if (!window || this.asked?.windowEnd === window.end || this.d.away.outSince() !== null) return;
    // Only while the answer changes something; a "heat now" was asked by somebody.
    if (this.d.radiator.status(now).running?.reason !== 'window') return;
    const opened = window.end - (window.toMin - window.fromMin) * 60;
    const lastSeen = this.lastSeen();
    if (now - Math.max(opened, lastSeen ?? -Infinity) < QUIET_SEC) return;

    this.asked = { ts: now, windowEnd: window.end };
    this.d.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(META_KEY, JSON.stringify(this.asked));
    insertEvent(this.d.db, 'presence_asked', now, { lastSeen });
    this.d.log('info', 'asked whether anybody is at home', { lastSeen });
  }

  /** In the bathroom, or as told by somebody. */
  private lastSeen(): UnixSeconds | null {
    const motion = this.d.lastMotion();
    const told = this.d.away.backTs();
    return motion === null || told === null ? (motion ?? told) : Math.max(motion, told);
  }
}
