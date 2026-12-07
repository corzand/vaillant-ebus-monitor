/**
 * Second bus write of the app, approved by the user on 23 Nov 2026 as an exception to the read-only rule
 * (the first is clock-sync.ts): the restart test of the phase 3 plan.
 *
 * Question: after the heating circuit has been off for a while, does the heat pump restart in its low
 * regime (0.3 kW electric instead of 0.5, seen only on 18 Nov 2026, after a summer shutdown)? If it does,
 * switching the circuit off at night and on in the warm hours would also put the compressor at its real
 * minimum.
 *
 * How: on up to MAX_ATTEMPTS days, at most one a day, starting between 13:00 and 15:00, the operating mode
 * of ZONE 1 goes from "day" to "off" for 1 h 45 (as on 18 Nov: 12:55–14:39) and back to "day". The series
 * ends after TARGET_RESTARTS tests followed by a compressor start, with one summary email.
 *
 * Safeguards:
 * - only `700/Z1OpMode`, only `off` and `day`, through `EbusctlZoneModeWriter`, which cannot send anything else;
 * - it starts only from "day", with a reading less than 3 minutes old, the compressor stopped, the circuit
 *   asking for heat and the outdoor temperature at least 1 °C below the shutdown threshold;
 * - it goes back to "day" only while the mode is still "off": a change made on the display wins;
 * - it never writes the value already set, and reads the mode back after each write;
 * - the state lives in the `restart_test` events, stored before the switch-off, so a restart of the app
 *   during the test (a deploy) still restores the mode; an unconfirmed switch-off stays open too, so a
 *   write that lands late is undone at the restore time;
 * - the restore is retried at every tick, with at most MAX_RESTORE_WRITES writes;
 * - email when something goes wrong: a failed write, or the zone still off 15 minutes after it was due.
 */
import { detectCycles } from '../analytics/cycles.ts';
import { compressorOn } from '../analytics/process-row.ts';
import { cycleRegime, type CycleRegime } from '../analytics/regime.ts';
import { HOME_TIME_ZONE, localDate, timeZoneOffsetSec } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import type { EbusdClient } from '../ebusd/client.ts';
import { loadAnalysisRows } from '../jobs/analysis.ts';
import type { Logger } from '../log.ts';
import type { Notifier } from '../notify/notifier.ts';
import { MAX_GAP_SEC } from '../report/daily.ts';
import type { Db } from '../store/db.ts';
import { insertEvent, latestRow } from '../store/queries.ts';
import { ebusctlWrite } from './ebusctl.ts';

/** How long the zone stays off. */
export const OFF_SEC = 105 * 60;
/** Local hours in which a test may start: from 13:00 to 14:59. */
export const START_FROM_HOUR = 13;
export const START_UNTIL_HOUR = 15;
/** Tests followed by a compressor start needed to end the series. */
export const TARGET_RESTARTS = 3;
/** Days with a test (started or failed) at most. */
export const MAX_ATTEMPTS = 5;
/** A test counts when the compressor starts within this after the restore. */
export const RESTART_WITHIN_SEC = 3 * 3600;
/** The result waits for the end of the restart cycle (7 hours on 18 Nov), up to this after the restore. */
export const RESULT_WAIT_SEC = 12 * 3600;
/** Email when the zone is still off this long after it was due back. */
export const RESTORE_ALERT_SEC = 15 * 60;
/** Writes of "day" per test at most; after that the zone is only checked. */
export const MAX_RESTORE_WRITES = 6;
/** The latest reading must be this recent to start. */
const FRESH_SEC = 180;
/** Start only this far below the shutdown threshold, so that the controller still asks for heat at the restore. */
const OUTDOOR_MARGIN = 1;
const CIRCUIT = '700';
const MESSAGE = 'Z1OpMode';

export type ZoneMode = 'off' | 'day';

/** Writes the operating mode of ZONE 1. Implementations must not be able to write anything else. */
export interface ZoneModeWriter {
  setZone1Mode(mode: ZoneMode): Promise<void>;
}

export interface RestartTestDeps {
  db: Db;
  ebusd: EbusdClient;
  writer: ZoneModeWriter;
  notifier: Notifier;
  log: Logger;
  timeZone?: string;
  /** Synchronised wall clock, in seconds. */
  clock?: () => UnixSeconds;
}

/** Data of a `restart_test` event; the event lasts from the switch-off to the restore. */
export interface TestData {
  /** Readings when the zone was switched off. */
  outdoorTemp: number | null;
  flowTemp: number | null;
  flowSetpoint: number | null;
  /** The switch-off was not confirmed: the test does not count, but stays open until the restore time. */
  failed?: string;
  /** The unconfirmed switch-off had landed by the restore time: the test counts after all. */
  offLate?: boolean;
  /** Mode read right after the switch-off, when it was not "off". */
  offReadBack?: string | null;
  /** "written": set back to "day" by the app; "found": no longer "off" (changed on the display). */
  restore?: 'written' | 'found';
  modeFound?: string;
  restoreWrites?: number;
  lastError?: string;
  /** The email about the zone still off has been sent. */
  alerted?: boolean;
}

export interface StoredTest {
  id: number;
  ts: UnixSeconds;
  tsEnd: UnixSeconds | null;
  data: TestData;
}

export interface TestResult {
  test: StoredTest;
  /** First compressor start within 3 hours of the restore, with the regime of its cycle. */
  restart: { start: UnixSeconds; end: UnixSeconds | undefined; regime: CycleRegime } | null;
  /** Still waiting for the start, or for the end of the restart cycle. */
  pending: boolean;
}

export type RestartTestTick =
  | { action: 'idle'; reason: string }
  | { action: 'started'; ok: boolean; error?: string }
  | { action: 'waiting'; restoreAt: UnixSeconds }
  | { action: 'restored'; how: 'written' | 'found' }
  | { action: 'restore_failed'; error: string }
  | { action: 'finished'; restarts: number; low: number };

export class RestartTest {
  private readonly d: RestartTestDeps;
  private readonly tz: string;
  private readonly clock: () => UnixSeconds;
  private busy = false;

  constructor(deps: RestartTestDeps) {
    this.d = deps;
    this.tz = deps.timeZone ?? HOME_TIME_ZONE;
    this.clock = deps.clock ?? (() => Math.round(Date.now() / 1000));
  }

  /**
   * One step, every 5 minutes and at startup, on readings already written to the database.
   * Call only while the Pi clock is synchronised.
   */
  async tick(outdoorShutdown: number): Promise<RestartTestTick> {
    if (this.busy) return { action: 'idle', reason: 'previous step still running' };
    this.busy = true;
    try {
      return await this.step(outdoorShutdown);
    } finally {
      this.busy = false;
    }
  }

  private async step(outdoorShutdown: number): Promise<RestartTestTick> {
    const now = this.clock();
    const tests = this.tests();
    const open = tests.find((t) => t.tsEnd === null);
    if (open) return this.restore(open, now);
    if (this.d.db.prepare(`SELECT 1 FROM events WHERE kind = 'restart_test_done'`).get()) return { action: 'idle', reason: 'finished' };

    const results = tests.filter((t) => t.data.failed === undefined).map((t) => this.result(t, now));
    // A restart counts when its cycle is long enough to judge the regime, or while it is still running.
    const restarts = results.filter((r) => r.restart !== null && (r.pending || r.restart.regime.lowRegime !== null)).length;
    if (restarts >= TARGET_RESTARTS || tests.length >= MAX_ATTEMPTS) {
      if (results.some((r) => r.pending)) return { action: 'idle', reason: 'waiting for the result of the last test' };
      return this.finish(tests, results, now);
    }
    return this.start(tests, now, outdoorShutdown);
  }

  private async start(tests: readonly StoredTest[], now: UnixSeconds, outdoorShutdown: number): Promise<RestartTestTick> {
    const hour = new Date((now + timeZoneOffsetSec(now, this.tz)) * 1000).getUTCHours();
    if (hour < START_FROM_HOUR || hour >= START_UNTIL_HOUR) return { action: 'idle', reason: 'outside the start window' };
    const today = localDate(now, this.tz);
    if (tests.some((t) => localDate(t.ts, this.tz) === today)) return { action: 'idle', reason: 'already tested today' };

    const row = latestRow(this.d.db, 'process');
    if (!row || now - (row['ts'] ?? 0) > FRESH_SEC) return { action: 'idle', reason: 'no recent reading' };
    const on = compressorOn({ compressorModulation: row['compressorModulation'] ?? null, electricPower: row['electricPower'] ?? null });
    if (on !== false) return { action: 'idle', reason: 'compressor running or unknown' };
    const flowSetpoint = row['flowSetpoint'] ?? null;
    if (flowSetpoint === null || flowSetpoint <= 0) return { action: 'idle', reason: 'no heat request' };
    const outdoorTemp = row['outdoorTemp'] ?? null;
    if (outdoorTemp === null || outdoorTemp > outdoorShutdown - OUTDOOR_MARGIN) return { action: 'idle', reason: 'too warm outside, or unknown' };
    const mode = await this.readMode();
    if (mode !== 'day') return { action: 'idle', reason: `zone 1 mode is ${mode ?? 'unreadable'}, not day` };

    const conditions = { outdoorTemp, flowTemp: row['flowTemp'] ?? null, flowSetpoint };
    // Stored before the write: if the app stops right after it, the restore still finds an open test.
    const test: StoredTest = { id: insertEvent(this.d.db, 'restart_test', now, conditions), ts: now, tsEnd: null, data: { ...conditions } };
    let error: string | undefined;
    try {
      await this.d.writer.setZone1Mode('off');
    } catch (err) {
      error = (err as Error).message;
    }
    const after = await this.readMode();
    if (after === 'off') {
      if (error !== undefined) this.update(test, { lastError: error });
      this.d.log('info', 'restart test: zone 1 switched off', conditions);
      return { action: 'started', ok: true, ...(error === undefined ? {} : { error }) };
    }

    // Not confirmed. The test stays open until the restore time, so a write that lands late is undone there.
    const failed = error ?? (after === null ? 'modo non leggibile dopo la scrittura' : `modo ${modeLabel(after)} dopo la scrittura`);
    this.update(test, { failed, offReadBack: after });
    this.d.log('error', 'restart test: zone 1 switch-off not confirmed', { error: failed, readBack: after });
    const last = tests.length + 1 >= MAX_ATTEMPTS;
    await this.d.notifier.send('prova di ripartenza: scrittura non riuscita', [
      `Alle ${time(now, this.tz)} ho provato a mettere la ZONE 1 su Spento per la prova di ripartenza, ma la scrittura non è confermata (${failed}).`,
      after === 'day' ? 'Il modo operativo risulta ancora su Giorno: non devi fare nulla.' : 'Non so se il modo operativo sia cambiato.',
      `Alle ${time(now + OFF_SEC, this.tz)} lo ricontrollo e, se è su Spento, lo rimetto su Giorno. ${last ? "Era l'ultimo tentativo previsto." : 'La prova la ripeto un altro giorno.'}`,
    ].join('\n'));
    return { action: 'started', ok: false, error: failed };
  }

  private async restore(test: StoredTest, now: UnixSeconds): Promise<RestartTestTick> {
    const due = test.ts + OFF_SEC;
    if (now < due) return { action: 'waiting', restoreAt: due };
    const mode = await this.readMode();
    if (mode === null) return this.restoreFailed(test, now, 'modo operativo della ZONE 1 non leggibile');
    if (mode !== 'off') return this.close(test, now, { restore: 'found', modeFound: mode });
    if (test.data.failed !== undefined) {
      // The switch-off was not confirmed but has landed: the zone was off after all, so the test counts.
      delete test.data.failed;
      this.update(test, { offLate: true });
    }

    const writes = test.data.restoreWrites ?? 0;
    if (writes >= MAX_RESTORE_WRITES) return this.restoreFailed(test, now, `ancora su Spento dopo ${writes} scritture di Giorno`);
    let error: string | undefined;
    try {
      await this.d.writer.setZone1Mode('day');
    } catch (err) {
      error = (err as Error).message;
    }
    this.update(test, { restoreWrites: writes + 1 });
    const after = await this.readMode();
    if (after === 'day') return this.close(test, now, { restore: 'written' });
    return this.restoreFailed(test, now, error ?? `riletto "${after ?? 'n/d'}" dopo la scrittura`);
  }

  private async restoreFailed(test: StoredTest, now: UnixSeconds, error: string): Promise<RestartTestTick> {
    this.update(test, { lastError: error });
    this.d.log('error', 'restart test: zone 1 not set back to day', { error });
    const due = test.ts + OFF_SEC;
    if (!test.data.alerted && now - due >= RESTORE_ALERT_SEC) {
      this.update(test, { alerted: true });
      await this.d.notifier.send('URGENTE: la ZONE 1 è ancora su Spento', [
        `Per la prova di ripartenza ${test.data.failed === undefined ? 'ho messo' : 'ho provato a mettere'} la ZONE 1 su Spento alle ${time(test.ts, this.tz)}. Alle ${time(due, this.tz)} dovevo rimetterla su Giorno, ma non ci riesco (${error}).`,
        'Rimettila su Giorno dal display della VRC 700 (modo operativo della ZONE 1).',
        'Intanto continuo a controllare ogni 5 minuti e ti scrivo appena la trovo di nuovo su Giorno.',
      ].join('\n'));
    }
    return { action: 'restore_failed', error };
  }

  private async close(test: StoredTest, now: UnixSeconds, patch: Pick<TestData, 'restore' | 'modeFound'>): Promise<RestartTestTick> {
    this.update(test, patch);
    this.d.db.prepare('UPDATE events SET ts_end = ? WHERE id = ?').run(now, test.id);
    this.d.log('info', 'restart test: zone 1 back', patch);
    if (test.data.alerted) {
      await this.d.notifier.send(
        'ZONE 1 di nuovo a posto',
        patch.restore === 'written'
          ? `Alle ${time(now, this.tz)} sono riuscito a rimettere la ZONE 1 su Giorno. Tutto a posto.`
          : `Alle ${time(now, this.tz)} ho trovato la ZONE 1 su ${modeLabel(patch.modeFound)}: immagino l'abbia cambiata tu dal display. Non la tocco più.`,
      );
    }
    return { action: 'restored', how: patch.restore! };
  }

  private async finish(tests: readonly StoredTest[], results: readonly TestResult[], now: UnixSeconds): Promise<RestartTestTick> {
    const restarted = results.filter((r) => r.restart !== null);
    const judged = restarted.filter((r) => r.restart!.regime.lowRegime !== null);
    const low = judged.filter((r) => r.restart!.regime.lowRegime === true).length;
    const unjudged = restarted.length - judged.length;
    insertEvent(this.d.db, 'restart_test_done', now, { attempts: tests.length, restarts: judged.length, low, unjudged });
    this.d.log('info', 'restart test finished', { attempts: tests.length, restarts: judged.length, low, unjudged });
    const byId = new Map(results.map((r) => [r.test.id, r]));
    const verdict =
      judged.length === 0
        ? 'Nessuna ripartenza giudicabile: il risultato non dice nulla.'
        : low === judged.length
          ? 'Dopo uno spegnimento la pompa riparte in regime basso: la prova delle ore calde può sfruttarlo.'
          : low === 0
            ? 'Lo spegnimento da solo non porta al regime basso: il 18 novembre è dipeso da altro.'
            : 'Risultato misto: ne parliamo guardando i dati.';
    const shortNote =
      unjudged === 0 ? [] : [`${unjudged === 1 ? 'Una ripartenza ha avuto un ciclo troppo breve' : `${unjudged} ripartenze hanno avuto cicli troppo brevi`} per giudicare il regime (servono almeno 20 minuti).`];
    await this.d.notifier.send(
      judged.length === 0 ? 'prova di ripartenza conclusa, senza ripartenze giudicabili' : `prova di ripartenza conclusa: regime basso in ${low} ripartenze su ${judged.length}`,
      [
        'Prove (regime normale: circa 0,5 kW a regime; regime basso: circa 0,3 kW, come il 18 novembre):',
        ...tests.map((t) => `- ${describeTest(t, byId.get(t.id), this.tz)}`),
        '',
        verdict,
        ...shortNote,
        'La prova è finita: da ora l\'app non scrive più il modo operativo.',
      ].join('\n'),
    );
    return { action: 'finished', restarts: judged.length, low };
  }

  /** The compressor start that followed a test, and the regime of its cycle. */
  private result(test: StoredTest, now: UnixSeconds): TestResult {
    const restoredAt = test.tsEnd ?? now;
    const rows = loadAnalysisRows(this.d.db, restoredAt, Math.min(now, restoredAt + RESULT_WAIT_SEC) + 1);
    const cycle = detectCycles(rows.map((r) => ({ ts: r.ts, on: r.compressorOn })), MAX_GAP_SEC).find((c) => c.start < restoredAt + RESTART_WITHIN_SEC);
    if (!cycle) return { test, restart: null, pending: now < restoredAt + RESTART_WITHIN_SEC };
    const regime = cycleRegime(rows, cycle.start, cycle.end ?? now + 1);
    return { test, restart: { start: cycle.start, end: cycle.end, regime }, pending: cycle.end === undefined && now < restoredAt + RESULT_WAIT_SEC };
  }

  private tests(): StoredTest[] {
    const rows = this.d.db.prepare(`SELECT id, ts, ts_end AS tsEnd, data FROM events WHERE kind = 'restart_test' ORDER BY ts, id`).all() as {
      id: number;
      ts: number;
      tsEnd: number | null;
      data: string | null;
    }[];
    return rows.map((r) => ({ id: r.id, ts: r.ts, tsEnd: r.tsEnd, data: r.data === null ? ({} as TestData) : (JSON.parse(r.data) as TestData) }));
  }

  private update(test: StoredTest, patch: Partial<TestData>): void {
    Object.assign(test.data, patch);
    this.d.db.prepare('UPDATE events SET data = ? WHERE id = ?').run(JSON.stringify(test.data), test.id);
  }

  private async readMode(): Promise<string | null> {
    try {
      const value = (await this.d.ebusd.read(CIRCUIT, MESSAGE, 0)).fields['value'];
      return typeof value === 'string' ? value : null;
    } catch (err) {
      this.d.log('warn', 'zone 1 mode read failed', { error: (err as Error).message });
      return null;
    }
  }
}

const number = (v: number | null, digits = 1) =>
  v === null ? 'n/d' : new Intl.NumberFormat('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);

function time(ts: UnixSeconds, timeZone: string): string {
  return new Intl.DateTimeFormat('it-IT', { timeZone, hour: '2-digit', minute: '2-digit' }).format(new Date(ts * 1000));
}

function modeLabel(mode: string | undefined): string {
  return ({ off: 'Spento', auto: 'Auto', day: 'Giorno', night: 'Notte' } as Record<string, string>)[mode ?? ''] ?? `"${mode ?? 'n/d'}"`;
}

/** One line of the summary email, in Italian. */
export function describeTest(test: StoredTest, result: TestResult | undefined, timeZone: string = HOME_TIME_ZONE): string {
  const day = new Intl.DateTimeFormat('it-IT', { timeZone, weekday: 'short', day: '2-digit', month: '2-digit' }).format(new Date(test.ts * 1000));
  const d = test.data;
  if (d.failed !== undefined) return `${day}: non partita (${d.failed})`;
  const parts = [
    `${day}, Spento dalle ${time(test.ts, timeZone)} alle ${test.tsEnd === null ? 'n/d' : time(test.tsEnd, timeZone)}` +
      (d.offLate ? ' (Spento arrivato in ritardo)' : '') +
      (d.restore === 'found' ? ` (rimessa su ${modeLabel(d.modeFound)} dal display)` : ''),
    `esterna ${number(d.outdoorTemp)} °C, richiesta ${number(d.flowSetpoint)} °C`,
  ];
  const r = result?.restart;
  if (!r) return `${parts.join(', ')}: nessuna ripartenza entro 3 ore`;
  const g = r.regime;
  const regime =
    g.lowRegime === null
      ? 'ciclo troppo corto per giudicare il regime'
      : `${g.lowRegime ? 'regime basso' : 'regime normale'}, ${number(g.steadyKw)} kW a regime (modulazione massima all'avvio ${number(g.peakModulation, 0)} %)`;
  return `${parts.join(', ')}: ripartita alle ${time(r.start, timeZone)}, ${regime}`;
}

/**
 * Sends exactly `write -c 700 Z1OpMode off` or `write -c 700 Z1OpMode day` to ebusctl
 * (ebusd's TCP command port, reachable only on the Docker network and from the Pi).
 */
export class EbusctlZoneModeWriter implements ZoneModeWriter {
  private readonly host: string;
  private readonly port: number;
  private readonly timeoutMs: number;

  constructor(host: string, port = 8888, timeoutMs = 15_000) {
    this.host = host;
    this.port = port;
    this.timeoutMs = timeoutMs;
  }

  async setZone1Mode(mode: ZoneMode): Promise<void> {
    if (mode !== 'off' && mode !== 'day') throw new Error(`zone 1 mode "${String(mode)}" refused`);
    await ebusctlWrite(this.host, this.port, `write -c ${CIRCUIT} ${MESSAGE} ${mode}`, this.timeoutMs);
  }
}
