/**
 * First bus write of the app (approved by the user on 14 Nov 2026, an exception to the read-only rule; the
 * other one is the restart test, restart-test.ts):
 * setting the date and time of the VRC 700, whose clock has no battery and is lost at every power cut.
 *
 * Safeguards:
 * - only `700/Date` and `700/Time`, through `EbusctlClockWriter`, which cannot send anything else;
 * - only with the Pi clock synchronised (the caller skips otherwise) and outside 23:58–00:02;
 * - only when the controller is more than 10 minutes off;
 * - at most one attempt per 24 hours, counted from the `clock_set` events, so also across restarts;
 * - the values are read back afterwards; every attempt is stored as an event and sent by email.
 */
import { HOME_TIME_ZONE, timeZoneOffsetSec } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import type { EbusdClient } from '../ebusd/client.ts';
import type { Logger } from '../log.ts';
import type { Notifier } from '../notify/notifier.ts';
import type { Db } from '../store/db.ts';
import { insertEvent } from '../store/queries.ts';
import { ebusctlWrite } from './ebusctl.ts';

export const MAX_DRIFT_SEC = 600;
export const MIN_INTERVAL_SEC = 24 * 3600;
/** After a write, the controller must be within this of the Pi. */
const VERIFY_TOLERANCE_SEC = 120;
const CIRCUIT = '700';

/** Writes the controller clock. Implementations must not be able to write anything else. */
export interface ClockWriter {
  setDateTime(date: string, time: string): Promise<void>;
}

export interface ClockSyncDeps {
  db: Db;
  ebusd: EbusdClient;
  writer: ClockWriter;
  notifier: Notifier;
  log: Logger;
  timeZone?: string;
  /** Synchronised wall clock, in seconds. */
  clock?: () => UnixSeconds;
}

export type ClockCheck =
  | { action: 'none'; driftSec: number }
  | { action: 'skipped'; reason: 'midnight' | 'unreadable' | 'recent_attempt'; driftSec?: number }
  | { action: 'set'; ok: boolean; driftSec: number; driftAfterSec: number | null; error?: string };

export class ClockSync {
  private readonly d: ClockSyncDeps;
  private readonly tz: string;
  private readonly clock: () => UnixSeconds;

  constructor(deps: ClockSyncDeps) {
    this.d = deps;
    this.tz = deps.timeZone ?? HOME_TIME_ZONE;
    this.clock = deps.clock ?? (() => Math.round(Date.now() / 1000));
  }

  /** Call only while the Pi clock is synchronised. */
  async check(): Promise<ClockCheck> {
    const now = this.clock();
    const { hour, minute } = localParts(now, this.tz);
    if ((hour === 23 && minute >= 58) || (hour === 0 && minute <= 2)) return { action: 'skipped', reason: 'midnight' };

    const before = await this.readControllerClock();
    if (before === null) {
      this.d.log('warn', 'controller clock unreadable');
      return { action: 'skipped', reason: 'unreadable' };
    }
    const driftSec = before.utc - this.clock();
    if (Math.abs(driftSec) <= MAX_DRIFT_SEC) return { action: 'none', driftSec };

    const last = this.d.db.prepare(`SELECT max(ts) AS ts FROM events WHERE kind = 'clock_set'`).get() as { ts: number | null };
    if (last.ts !== null && now - last.ts < MIN_INTERVAL_SEC) {
      this.d.log('warn', 'controller clock off, but already set in the last 24 hours', { driftSec, lastAttempt: last.ts });
      return { action: 'skipped', reason: 'recent_attempt', driftSec };
    }

    const target = formatController(this.clock(), this.tz);
    let error: string | undefined;
    let driftAfterSec: number | null = null;
    try {
      await this.d.writer.setDateTime(target.date, target.time);
      const after = await this.readControllerClock();
      driftAfterSec = after === null ? null : after.utc - this.clock();
    } catch (err) {
      error = (err as Error).message;
    }
    const ok = error === undefined && driftAfterSec !== null && Math.abs(driftAfterSec) <= VERIFY_TOLERANCE_SEC;
    const data = { ok, before: before.text, written: `${target.date} ${target.time}`, driftSec, driftAfterSec, error };
    insertEvent(this.d.db, 'clock_set', now, data);
    this.d.log(ok ? 'info' : 'error', 'controller clock set', data);
    await this.d.notifier.send(
      ok ? 'orologio della centralina corretto' : 'correzione dell\'orologio della centralina NON riuscita',
      [
        `La VRC 700 segnava ${before.text}, ${formatDrift(driftSec)} rispetto al Pi (probabilmente dopo un'interruzione di corrente).`,
        `Scritto: ${target.date} ${target.time}.`,
        ok
          ? `Riletto: scarto di ${Math.abs(driftAfterSec!)} s. Tutto a posto.`
          : `Esito: ${error ?? (driftAfterSec === null ? 'rilettura non riuscita' : `scarto ancora di ${formatDrift(driftAfterSec)}`)}. Nessun altro tentativo per 24 ore: controlla data e ora sul display.`,
      ].join('\n'),
    );
    return { action: 'set', ok, driftSec, driftAfterSec, ...(error === undefined ? {} : { error }) };
  }

  private async readControllerClock(): Promise<{ utc: UnixSeconds; text: string } | null> {
    try {
      const date = (await this.d.ebusd.read(CIRCUIT, 'Date', 0)).fields['value'];
      const time = (await this.d.ebusd.read(CIRCUIT, 'Time', 0)).fields['value'];
      if (typeof date !== 'string' || typeof time !== 'string') return null;
      const utc = parseController(date, time, this.tz);
      return utc === null ? null : { utc, text: `${date} ${time}` };
    } catch (err) {
      this.d.log('warn', 'controller clock read failed', { error: (err as Error).message });
      return null;
    }
  }
}

/** `14.11.2026` + `23:26:20`, local time of `timeZone`, to a UTC instant. */
export function parseController(date: string, time: string, timeZone: string = HOME_TIME_ZONE): UnixSeconds | null {
  const d = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(date);
  const t = /^(\d{2}):(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const naive = Date.UTC(Number(d[3]), Number(d[2]) - 1, Number(d[1]), Number(t[1]), Number(t[2]), Number(t[3])) / 1000;
  if (!Number.isFinite(naive)) return null;
  const firstGuess = naive - timeZoneOffsetSec(naive, timeZone);
  return naive - timeZoneOffsetSec(firstGuess, timeZone);
}

/** Local date and time in the controller's format. */
export function formatController(utc: UnixSeconds, timeZone: string = HOME_TIME_ZONE): { date: string; time: string } {
  const p = localParts(utc, timeZone);
  const two = (n: number) => String(n).padStart(2, '0');
  return { date: `${two(p.day)}.${two(p.month)}.${p.year}`, time: `${two(p.hour)}:${two(p.minute)}:${two(p.second)}` };
}

function localParts(utc: UnixSeconds, timeZone: string) {
  const local = new Date((utc + timeZoneOffsetSec(utc, timeZone)) * 1000);
  return {
    year: local.getUTCFullYear(),
    month: local.getUTCMonth() + 1,
    day: local.getUTCDate(),
    hour: local.getUTCHours(),
    minute: local.getUTCMinutes(),
    second: local.getUTCSeconds(),
  };
}

function formatDrift(sec: number): string {
  const abs = Math.abs(sec);
  const text = abs >= 86_400 ? `${Math.round(abs / 86_400)} giorni` : abs >= 3600 ? `${Math.round(abs / 3600)} ore` : `${Math.round(abs / 60)} minuti`;
  return `${text} ${sec < 0 ? 'indietro' : 'avanti'}`;
}

/**
 * Sends exactly `write -c 700 Date <dd.mm.yyyy>` and `write -c 700 Time <hh:mm:ss>` to ebusctl
 * (ebusd's TCP command port, reachable only on the Docker network and from the Pi).
 */
export class EbusctlClockWriter implements ClockWriter {
  private readonly host: string;
  private readonly port: number;
  private readonly timeoutMs: number;

  constructor(host: string, port = 8888, timeoutMs = 15_000) {
    this.host = host;
    this.port = port;
    this.timeoutMs = timeoutMs;
  }

  async setDateTime(date: string, time: string): Promise<void> {
    if (!/^\d{2}\.\d{2}\.\d{4}$/.test(date) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) throw new Error(`invalid date/time ${date} ${time}`);
    await ebusctlWrite(this.host, this.port, `write -c ${CIRCUIT} Date ${date}`, this.timeoutMs);
    await ebusctlWrite(this.host, this.port, `write -c ${CIRCUIT} Time ${time}`, this.timeoutMs);
  }
}
