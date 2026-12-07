import type { Health } from '../acquisition/acquisition.ts';
import type { Interval, UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import type { Notifier } from '../notify/notifier.ts';
import type { Db } from '../store/db.ts';

export interface HeartbeatConfig {
  /** Healthchecks.io ping URL of the "system" check: app alive and database writable. */
  systemUrl: string | undefined;
  /** Ping URL of the "bus" check: valid readings from ebusd in the last 15 minutes. */
  busUrl: string | undefined;
  /** Offline duration after which a summary is sent when connectivity comes back. */
  outageNoticeSec: number;
}

type Fetch = typeof fetch;

const when = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
export const formatTime = (ts: UnixSeconds) => when.format(new Date(ts * 1000));

/**
 * Outbound pings to an external watcher, which emails when they stop (Pi off, Wi-Fi down, app stuck).
 * Nothing is exposed to the internet. When pings work again after a long failure, a summary is sent.
 */
export class Heartbeat {
  private readonly config: HeartbeatConfig;
  private readonly notifier: Notifier;
  private readonly log: Logger;
  private readonly fetchFn: Fetch;
  private failingSince: UnixSeconds | undefined;

  constructor(config: HeartbeatConfig, notifier: Notifier, log: Logger, fetchFn: Fetch = fetch) {
    this.config = config;
    this.notifier = notifier;
    this.log = log;
    this.fetchFn = fetchFn;
  }

  async beat(health: Health, now: UnixSeconds): Promise<void> {
    const { systemUrl, busUrl } = this.config;
    if (systemUrl && health.lastFlushError === null) await this.track(await this.ping(systemUrl), now);
    const busOk = !health.busDown && health.lastSuccessAgeSec !== null && health.lastSuccessAgeSec < 15 * 60;
    if (busUrl && busOk) await this.ping(busUrl);
  }

  private async track(ok: boolean, now: UnixSeconds): Promise<void> {
    if (!ok) {
      this.failingSince ??= now;
      return;
    }
    if (this.failingSince !== undefined && now - this.failingSince >= this.config.outageNoticeSec) {
      await this.notifier.send(
        'di nuovo online',
        `Il sistema non ha raggiunto internet dalle ${formatTime(this.failingSince)} alle ${formatTime(now)} circa.\n` +
          'La raccolta dei dati è continuata in locale: nessun dato perso per la rete.',
      );
    }
    this.failingSince = undefined;
  }

  private async ping(url: string): Promise<boolean> {
    try {
      const response = await this.fetchFn(url, { signal: AbortSignal.timeout(10_000) });
      return response.ok;
    } catch (err) {
      this.log('warn', 'heartbeat ping failed', { error: (err as Error).message });
      return false;
    }
  }
}

/** Period without any reading before this start (Pi off, app stopped), if longer than `thresholdSec`. */
export function downtimeBeforeStart(db: Db, now: UnixSeconds, thresholdSec: number): Interval | null {
  const last = (db.prepare('SELECT max(ts) AS ts FROM process').get() as { ts: number | null }).ts;
  return last !== null && now - last > thresholdSec ? { start: last, end: now } : null;
}
