import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import { formatTime } from '../monitor/heartbeat.ts';
import type { Notifier } from '../notify/notifier.ts';
import type { Db } from '../store/db.ts';
import { tahomaCall, TahomaError, type TahomaConfig, type TahomaFailure } from './client.ts';

/**
 * An email when the TaHoma has not answered for a while, and one when it is back: its local API is known to
 * stay closed after a restart and its token to expire after some months, and nobody would notice before
 * needing the shutters. Kept in the database, so a restart of the app does not write again.
 */

/** Checked every quarter of an hour (src/jobs/runner.ts); a restart or an update of the box is over by then. */
export const SILENT_SEC = 40 * 60;
const META_KEY = 'tahoma_silent';

interface Silence {
  since: UnixSeconds;
  mailed: boolean;
}

const WHY: Record<TahomaFailure, string> = {
  token: "Non accetta più il token. Nell'app TaHoma apri il menu della modalità sviluppatore, genera un token nuovo e mettilo in TAHOMA_TOKEN nel file .env del Pi.",
  refused: "Risponde, ma con un errore. Prova a riavviarlo; se continua, controlla nell'app TaHoma che la modalità sviluppatore sia attiva.",
  offline: "Non risponde in rete. Controlla che sia acceso e che l'indirizzo sia quello di TAHOMA_HOST; dopo un riavvio la modalità sviluppatore può restare chiusa: prova a staccare la corrente per qualche minuto.",
};

export class TahomaWatch {
  private readonly db: Db;
  private readonly config: TahomaConfig;
  private readonly notifier: Notifier;
  private readonly log: Logger;

  constructor(db: Db, config: TahomaConfig, notifier: Notifier, log: Logger) {
    this.db = db;
    this.config = config;
    this.notifier = notifier;
    this.log = log;
  }

  async check(now: UnixSeconds): Promise<void> {
    const silence = this.silence();
    let failure: TahomaFailure | null = null;
    try {
      await tahomaCall(this.config, 'GET', '/setup/gateways');
    } catch (err) {
      failure = err instanceof TahomaError ? err.kind : 'refused';
      if (!silence) this.log('warn', 'tahoma not answering', { error: (err as Error).message });
    }
    if (!failure) {
      if (!silence) return;
      this.save(null);
      this.log('info', 'tahoma back', { after: now - silence.since });
      if (silence.mailed) await this.notifier.send('il TaHoma risponde di nuovo', `Le persiane si comandano di nuovo dalla dashboard. Il TaHoma non rispondeva dalle ${formatTime(silence.since)}.`);
      return;
    }
    const since = silence?.since ?? now;
    const due = !silence?.mailed && now - since >= SILENT_SEC;
    if (!silence || due) this.save({ since, mailed: due });
    if (due) await this.notifier.send('il TaHoma non risponde', `Dalle ${formatTime(since)} le persiane non si comandano dalla dashboard; il telecomando funziona.\n${WHY[failure]}\nTi scrivo di nuovo quando risponde.`);
  }

  private silence(): Silence | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as Silence | null) : null;
  }

  private save(next: Silence | null): void {
    this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(META_KEY, JSON.stringify(next));
  }
}
