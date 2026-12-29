import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import { formatTime } from '../monitor/heartbeat.ts';
import type { Notifier } from '../notify/notifier.ts';
import type { Db } from '../store/db.ts';
import { insertEvent } from '../store/queries.ts';
import { plugRows, RECIRC_DEVICE } from './reader.ts';
import { MAX_GAP_SEC, RECIRC_ON_W, runsAbove } from './summary.ts';

/** The recirculation pump runs 5 minutes per motion-sensor trigger; past this it is stuck on. */
export const RECIRC_ALERT_SEC = 20 * 60;

const META_START = 'recirc_alert_start';
const META_EVENT = 'recirc_alert_event';
const META_CLOSED = 'recirc_alert_closed';

export type RecircAlertResult = { action: 'none' } | { action: 'alerted'; start: UnixSeconds } | { action: 'closed'; start: UnixSeconds; end: UnixSeconds };

/**
 * Email when the recirculation pump stays on longer than RECIRC_ALERT_SEC (on 8–9 Dec 2026 it ran
 * 28 hours: the routine's switch-off never came), and again when it stops. Alert only: switching
 * the pump is the routine's business (src/control/recirc.ts). The current run is rebuilt from the stored readings, so a restart changes nothing;
 * while the plug does not answer, a run is neither alerted nor closed.
 */
export class RecircAlert {
  private readonly db: Db;
  private readonly notifier: Notifier;
  private readonly log: Logger;

  constructor(db: Db, notifier: Notifier, log: Logger) {
    this.db = db;
    this.notifier = notifier;
    this.log = log;
  }

  async check(now: UnixSeconds): Promise<RecircAlertResult> {
    const rows = plugRows(this.db, RECIRC_DEVICE, now - 2 * 86_400, now + 1);
    const latest = rows.at(-1);
    if (!latest || now - latest.ts > MAX_GAP_SEC) return { action: 'none' };
    const runs = runsAbove(rows, RECIRC_ON_W, latest.ts + 60);
    const current = latest.powerW >= RECIRC_ON_W ? runs.at(-1) : undefined;
    const alerted = Number(this.meta(META_START) ?? 0);

    if (current && current.start !== alerted && latest.ts + 60 - current.start >= RECIRC_ALERT_SEC) {
      const id = insertEvent(this.db, 'recirc_long', current.start, { limitMin: RECIRC_ALERT_SEC / 60 });
      this.setMeta(META_START, String(current.start));
      this.setMeta(META_EVENT, String(id));
      this.log('warn', 'recirculation pump on too long', { since: current.start });
      await this.notifier.send(
        `ricircolo acceso da ${Math.round((latest.ts + 60 - current.start) / 60)} minuti`,
        `La pompa di ricircolo dell'acqua calda è accesa dalle ${formatTime(current.start)}, ben oltre i pochi minuti di una routine.\n` +
          "Se la routine del ricircolo è attiva, il Pi prova già a spegnerla; altrimenti controlla l'automazione che la accende o spegnila dall'app della presa. Ti scrivo di nuovo quando si spegne.",
      );
      return { action: 'alerted', start: current.start };
    }

    if (!current && alerted > 0 && this.meta(META_CLOSED) !== String(alerted)) {
      const run = runs.find((r) => r.start === alerted);
      const end = run?.end ?? latest.ts;
      const minutes = Math.round((end - alerted) / 60);
      this.db.prepare('UPDATE events SET ts_end = ? WHERE id = ?').run(end, Number(this.meta(META_EVENT) ?? 0));
      this.setMeta(META_CLOSED, String(alerted));
      this.log('info', 'recirculation pump off again', { since: alerted, minutes });
      await this.notifier.send(
        `ricircolo spento dopo ${minutes} minuti`,
        `La pompa di ricircolo, accesa dalle ${formatTime(alerted)}, si è spenta alle ${formatTime(end)}: è rimasta accesa ${minutes} minuti.`,
      );
      return { action: 'closed', start: alerted, end };
    }
    return { action: 'none' };
  }

  private meta(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value;
  }

  private setMeta(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value);
  }
}
