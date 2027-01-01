import type { UnixSeconds } from '../analytics/types.ts';
import { HOME_TIME_ZONE } from '../analytics/time.ts';
import type { Logger } from '../log.ts';
import type { Notifier } from '../notify/notifier.ts';
import { windowAt } from '../radiator/logic.ts';
import type { Db } from '../store/db.ts';
import { insertEvent } from '../store/queries.ts';
import type { AwaySwitch } from './away.ts';
import type { RadiatorController } from './radiator.ts';

/**
 * "Are you at home?": asked when the radiator's routine is heating and nobody has been in the bathroom for an
 * hour. The sensor is only there, so an hour without motion does not mean that nobody is at home: a person
 * says it. An email tells of the question (a phone shows it on the watch too); the answers are the watch's
 * "back home" and "going out" (src/web/watch-commands.ts). Without an answer everything goes on as before.
 *
 * At most once in each window of the routine. It switches nothing. It exists only with PRESENCE_QUESTION=on
 * in the environment, and needs the "away" switch.
 */

/** Without motion for this long, and no sooner than this after the window opened. */
export const QUIET_SEC = 3600;
const META_KEY = 'presence_question';
/** The hour alone: everything in the email is of the same day. */
const clock = new Intl.DateTimeFormat('it-IT', { timeZone: HOME_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const formatHour = (ts: UnixSeconds) => clock.format(ts * 1000);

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
  notifier: Notifier;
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
  async tick(now: UnixSeconds): Promise<void> {
    const settings = this.d.radiator.getSettings();
    const window = windowAt(settings, now);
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
    const until = Math.min(window.end, (lastSeen ?? now) + (window.ahead ? settings.awaySec : settings.presentSec));
    await this.d.notifier.send(
      'siete in casa?',
      `Il termosifone scalda il bagno, ma ${lastSeen === null ? 'non ci è ancora entrato nessuno' : `dalle ${formatHour(lastSeen)} non ci entra nessuno`}.\n\nRispondi da «Casa» sull'orologio: «Siamo in casa» o «Siamo fuori».\nSenza risposta resta tutto com'è: il termosifone si ferma al più tardi alle ${formatHour(until)}.`,
    );
  }

  /** In the bathroom, or as told by somebody. */
  private lastSeen(): UnixSeconds | null {
    const motion = this.d.lastMotion();
    const told = this.d.away.backTs();
    return motion === null || told === null ? (motion ?? told) : Math.max(motion, told);
  }
}
