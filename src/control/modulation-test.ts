/**
 * Third bus write of the app, approved by the user on 6 Dec 2026 ("prepara tu la prova in autonomia, fai tu
 * la modifica anche del settaggio"): a 4-day test of the VRC 700 room modulation.
 *
 * Question: with "room activation = modulation" the controller lowers the flow when the room sensor is above
 * the setpoint, e.g. when the pellet stove in the basement warms the house. Does it save electricity while
 * keeping the rooms at about 21 °C?
 *
 * The three settings, written in this order and put back in the reverse one:
 *
 *   setting                       before   during the test
 *   heating curve (Hc1HeatCurve)  0.20     0.10
 *   ZONE 1 day temp (Z1DayTemp)   17.5     20.0   (it becomes the room target of the sensor next to the door)
 *   room activation               off      modulating
 *
 * The test started on 7 Dec 2026 at 00:12 with the day temperature at 20.5. The controller takes off only
 * about 1 °C of flow per °C of room deviation, so with 20.5 it asked 0.8 °C more than the previous settings
 * (15 % more electricity overnight, rooms at 21.5 °C). Approved by the user the same morning: 20.0. A running
 * test found at 20.5 is moved to 20.0 with one write (EARLIER_SETPOINT).
 *
 * Timeline: the test starts at the first 00:10 after it is enabled (between 00:10 and 06:00, so that the first
 * day is whole), lasts TEST_DAYS calendar days and is undone at 00:10 of the day after. Every morning at 8
 * an email compares the day before with the previous settings at the same outdoor temperature
 * (modulation-report.ts).
 *
 * Safeguards:
 * - only these three messages and these six values, through `EbusctlHeatingWriter`, which cannot send anything else;
 * - it starts only from the expected previous values, with automatic curve adaptation off, ZONE 1 on "day"
 *   and a reading less than 3 minutes old; it never writes the value already set and reads back after each write;
 * - a setting changed on the display wins: the app stops, writes nothing more and sends an email;
 * - it stops early, putting the previous settings back, when the room sensor averages below 20.0 °C or
 *   reaches 22.0 °C over 6 hours (raised from 21.3 by the user: the pellet stove can lift it past 21.5), with 3 cycles under 15 minutes or more than 15 starts in 24 hours, with the request above
 *   27 °C for 2 hours with more than 0 °C outside, or with the backup heater on;
 * - the state lives in the `modulation_test` event, stored before the first write, so a restart of the app
 *   still finishes the test; a start interrupted half-way is undone;
 * - the restore is retried at every tick, with at most MAX_RESTORE_WRITES writes; an urgent email when the
 *   previous settings are not back 15 minutes after they were due.
 */
import { detectCycles } from '../analytics/cycles.ts';
import { compressorOn } from '../analytics/process-row.ts';
import { HOME_TIME_ZONE, localDate, localToUtc, timeZoneOffsetSec } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import type { EbusdClient } from '../ebusd/client.ts';
import type { Logger } from '../log.ts';
import type { Notifier } from '../notify/notifier.ts';
import { nextDate, previousDate } from '../report/build.ts';
import { MAX_GAP_SEC } from '../report/daily.ts';
import type { Db } from '../store/db.ts';
import { insertEvent, latestRow, seriesRaw } from '../store/queries.ts';
import { ebusctlWrite } from './ebusctl.ts';
import { baseline, compareDay, dayMetrics, describeBaseline, describeDay, describeSummary, type DayComparison } from './modulation-report.ts';

export const TEST_DAYS = 4;
/** Local start and end time: 00:10, away from the clock-sync blackout (23:58–00:02). */
const START_MINUTE = 10;
/** The test starts only before this local hour, so that its first day is whole. */
const START_UNTIL_HOUR = 6;
/** The latest reading must be this recent to start. */
const FRESH_SEC = 180;
/** Email when the previous settings are still not back this long after they were due. */
export const RESTORE_ALERT_SEC = 15 * 60;
/** Writes during the restore at most; after that the settings are only checked. */
export const MAX_RESTORE_WRITES = 9;

/** Stop limits (see the header). The room sensor reads ~0.3 °C below the rooms. */
export const LIMITS = {
  roomWindowSec: 6 * 3600,
  roomMin: 20.0,
  /** Set by the user on 6 Dec 2026: with the pellet stove on, the sensor can go past 21.5 °C. */
  roomMax: 22.0,
  shortCycleSec: 15 * 60,
  maxShortCycles: 3,
  maxStarts: 15,
  requestWindowSec: 2 * 3600,
  requestMax: 27,
  requestMinOutdoor: 0,
  heaterWindowSec: 15 * 60,
} as const;

export type Setting = 'curve' | 'setpoint' | 'roomSwitch';
export type SettingValue = number | string;

const MESSAGES: Record<Setting, string> = { curve: 'Hc1HeatCurve', setpoint: 'Z1DayTemp', roomSwitch: 'Hc1RoomTempSwitchOn' };
export const BEFORE = { curve: 0.2, setpoint: 17.5, roomSwitch: 'off' } as const;
export const DURING = { curve: 0.1, setpoint: 20.0, roomSwitch: 'modulating' } as const;
/** Day temperature of the first hours of the test (7 Dec 2026, from 00:12): still a test value, moved to DURING.setpoint. */
export const EARLIER_SETPOINT = 20.5;
/** Writes of DURING.setpoint over EARLIER_SETPOINT at most; after that the test stops. */
export const MAX_ADJUST_WRITES = 3;
/** Order of the writes at the start; the restore goes the other way. */
const START_ORDER: readonly Setting[] = ['curve', 'setpoint', 'roomSwitch'];
const RESTORE_ORDER: readonly Setting[] = ['roomSwitch', 'setpoint', 'curve'];
const LABELS: Record<Setting, string> = { curve: 'curva', setpoint: 'temperatura giorno della ZONE 1', roomSwitch: 'attivazione ambiente' };
const CIRCUIT = '700';

/** Writes the three settings of the test. Implementations must not be able to write anything else. */
export interface HeatingWriter {
  write(setting: Setting, value: SettingValue): Promise<void>;
}

export interface ModulationTestDeps {
  db: Db;
  ebusd: EbusdClient;
  writer: HeatingWriter;
  notifier: Notifier;
  log: Logger;
  timeZone?: string;
  /** Synchronised wall clock, in seconds. */
  clock?: () => UnixSeconds;
}

export type Outcome = 'completed' | 'stopped' | 'display' | 'start_failed';

/** Data of the `modulation_test` event; the event lasts from the first write to the restore. */
export interface TestData {
  status: 'starting' | 'running' | 'restoring' | 'done';
  /** Planned end: 00:10 of the day after the last test day. */
  endAt: UnixSeconds;
  /** Settings the app has set to the test value. */
  written: Setting[];
  outcome?: Outcome;
  /** Why the test stopped early or did not start. */
  reason?: string;
  /** Values found at the end that were neither the test nor the previous ones (changed on the display). */
  found?: Partial<Record<Setting, SettingValue | null>>;
  restoreWrites?: number;
  restoreFrom?: UnixSeconds;
  lastError?: string;
  /** The urgent email about the restore has been sent. */
  alerted?: boolean;
  /** Test days already reported by the morning email. */
  mailed?: string[];
  /** When the day temperature went from EARLIER_SETPOINT to DURING.setpoint (absent: started with it, or not yet). */
  adjustedAt?: UnixSeconds;
  adjustWrites?: number;
}

export interface StoredTest {
  id: number;
  ts: UnixSeconds;
  tsEnd: UnixSeconds | null;
  data: TestData;
}

export type ModulationTestTick =
  | { action: 'idle'; reason: string }
  | { action: 'started'; ok: boolean; error?: string }
  | { action: 'running' }
  | { action: 'adjusted'; ok: boolean; error?: string }
  | { action: 'stopping'; outcome: Outcome; reason?: string }
  | { action: 'restored'; outcome: Outcome }
  | { action: 'restore_failed'; error: string };

export class ModulationTest {
  private readonly d: ModulationTestDeps;
  private readonly tz: string;
  private readonly clock: () => UnixSeconds;
  private busy = false;

  constructor(deps: ModulationTestDeps) {
    this.d = deps;
    this.tz = deps.timeZone ?? HOME_TIME_ZONE;
    this.clock = deps.clock ?? (() => Math.round(Date.now() / 1000));
  }

  /** One step, every 5 minutes and at startup, on readings already written. Call only with the clock synchronised. */
  async tick(): Promise<ModulationTestTick> {
    if (this.busy) return { action: 'idle', reason: 'previous step still running' };
    this.busy = true;
    try {
      return await this.step();
    } finally {
      this.busy = false;
    }
  }

  private async step(): Promise<ModulationTestTick> {
    const now = this.clock();
    const test = this.test();
    if (!test) return this.start(now);
    switch (test.data.status) {
      case 'done':
        return { action: 'idle', reason: 'finished' };
      case 'starting':
        // The app stopped half-way through the start: undo what was written.
        return this.stop(test, now, 'stopped', 'avvio interrotto (riavvio dell\'app durante le scritture)');
      case 'restoring':
        return this.restore(test, now);
      case 'running':
        return this.check(test, now);
    }
  }

  // --- start ------------------------------------------------------------------------------------

  private async start(now: UnixSeconds): Promise<ModulationTestTick> {
    const local = new Date((now + timeZoneOffsetSec(now, this.tz)) * 1000);
    const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
    if (minutes < START_MINUTE || minutes >= START_UNTIL_HOUR * 60) return { action: 'idle', reason: 'outside the start window' };

    const row = latestRow(this.d.db, 'process');
    if (!row || now - (row['ts'] ?? 0) > FRESH_SEC) return { action: 'idle', reason: 'no recent reading' };
    const current = await this.readAll();
    for (const s of START_ORDER) {
      if (!same(s, current[s], BEFORE[s])) return { action: 'idle', reason: `${MESSAGES[s]} is ${String(current[s])}, not ${BEFORE[s]}` };
    }
    const adapt = await this.read('AdaptHeatCurve');
    if (adapt !== 'no') return { action: 'idle', reason: `AdaptHeatCurve is ${String(adapt)}, not no` };
    const mode = await this.read('Z1OpMode');
    if (mode !== 'day') return { action: 'idle', reason: `Z1OpMode is ${String(mode)}, not day` };

    const startDate = localDate(now, this.tz);
    const data: TestData = { status: 'starting', endAt: endOf(startDate, this.tz), written: [] };
    // Stored before the first write: if the app stops in the middle, the next tick undoes what was written.
    const test: StoredTest = { id: insertEvent(this.d.db, 'modulation_test', now, data), ts: now, tsEnd: null, data };
    for (const s of START_ORDER) {
      const error = await this.writeChecked(s, DURING[s]);
      if (error !== null) {
        this.d.log('error', 'modulation test: start failed', { setting: s, error });
        this.update(test, { lastError: error });
        await this.stop(test, now, 'start_failed', `scrittura di ${LABELS[s]} non riuscita (${error})`);
        return { action: 'started', ok: false, error };
      }
      this.update(test, { written: [...test.data.written, s] });
    }
    this.update(test, { status: 'running' });
    this.d.log('info', 'modulation test started', { endAt: test.data.endAt });
    await this.d.notifier.send('prova della modulazione ambiente: avviata', [
      `Alle ${time(now, this.tz)} ho impostato la VRC 700 per la prova:`,
      `- curva da ${fmtSetting('curve', BEFORE.curve)} a ${fmtSetting('curve', DURING.curve)};`,
      `- temperatura giorno della ZONE 1 da ${fmtSetting('setpoint', BEFORE.setpoint)} a ${fmtSetting('setpoint', DURING.setpoint)};`,
      '- attivazione ambiente da Nessuno a Modulazione.',
      '',
      `La prova dura ${TEST_DAYS} giorni: rimetto le impostazioni di prima ${dateTime(test.data.endAt, this.tz)}. Ogni mattina alle 8 ti mando il confronto con il giorno prima.`,
      'La interrompo da solo se il sensore della VRC 700 resta in media sotto 20,0 °C o arriva a 22,0 °C sulle 6 ore, se i cicli si accorciano troppo, se la mandata richiesta sale oltre 27 °C con fuori sopra zero, o se si accende la resistenza.',
      'Se cambi una di queste impostazioni dal display, la prova si ferma e non scrivo più nulla.',
      'Se accendi la stufa a pellet, segnati quando: quei giorni li valutiamo a parte.',
    ].join('\n'));
    return { action: 'started', ok: true };
  }

  // --- running ----------------------------------------------------------------------------------

  private async check(test: StoredTest, now: UnixSeconds): Promise<ModulationTestTick> {
    if (now >= test.data.endAt) return this.stop(test, now, 'completed');
    const current = await this.readAll();
    if (current.setpoint !== null && same('setpoint', current.setpoint, EARLIER_SETPOINT)) return this.adjust(test, now);
    const changed = START_ORDER.filter((s) => current[s] !== null && !same(s, current[s], DURING[s]));
    if (changed.length > 0) return this.displayChange(test, now, current);
    const reason = this.limitReached(test, now);
    if (reason !== null) return this.stop(test, now, 'stopped', reason);
    return { action: 'running' };
  }

  /** Moves the day temperature from the first hours' 20.5 to 20.0 (approved on 7 Dec 2026). */
  private async adjust(test: StoredTest, now: UnixSeconds): Promise<ModulationTestTick> {
    const writes = test.data.adjustWrites ?? 0;
    if (writes >= MAX_ADJUST_WRITES) {
      return this.stop(test, now, 'stopped', `temperatura giorno ancora a ${fmtSetting('setpoint', EARLIER_SETPOINT)} dopo ${writes} scritture di ${fmtSetting('setpoint', DURING.setpoint)}`);
    }
    this.update(test, { adjustWrites: writes + 1 });
    const error = await this.writeChecked('setpoint', DURING.setpoint);
    if (error !== null) {
      this.update(test, { lastError: error });
      this.d.log('error', 'modulation test: day temperature not moved to 20.0', { error });
      return { action: 'adjusted', ok: false, error };
    }
    this.update(test, { adjustedAt: now });
    this.d.log('info', 'modulation test: day temperature moved to 20.0');
    await this.d.notifier.send('prova della modulazione ambiente: temperatura giorno a 20,0 °C', [
      `Alle ${time(now, this.tz)} ho portato la temperatura giorno della ZONE 1 da ${fmtSetting('setpoint', EARLIER_SETPOINT)} a ${fmtSetting('setpoint', DURING.setpoint)}, come deciso stamattina. Curva (0,10) e attivazione ambiente (Modulazione) restano come sono.`,
      `La prova continua fino a ${dateTime(test.data.endAt, this.tz)}, poi rimetto le impostazioni di prima (Nessuno, 17,5 °C, curva 0,20).`,
    ].join('\n'));
    return { action: 'adjusted', ok: true };
  }

  /** The first stop limit reached, in Italian, or null. */
  limitReached(test: StoredTest, now: UnixSeconds): string | null {
    const from = Math.max(test.ts, now - 86_400);
    const available = new Set((this.d.db.prepare('PRAGMA table_info(process)').all() as { name: string }[]).map((c) => c.name));
    const cols = ['roomTemp', 'flowSetpoint', 'outdoorTemp', 'compressorModulation', 'electricPower', 'heaterOn'].filter((c) => available.has(c));
    // One hour more, so that a cycle already running at `from` is seen starting before it and not counted.
    const raw = seriesRaw(this.d.db, 'process', cols, from - 3600, now + 1);
    const col = (c: string) => raw.values[c] ?? raw.ts.map(() => null);
    const since = (sec: number) => raw.ts.map((t, i) => [t, i] as const).filter(([t]) => t >= now - sec).map(([, i]) => i);

    if (since(LIMITS.heaterWindowSec).some((i) => (col('heaterOn')[i] ?? 0) > 0)) return 'resistenza elettrica accesa';

    if (now - test.ts >= LIMITS.roomWindowSec) {
      const rooms = since(LIMITS.roomWindowSec).map((i) => col('roomTemp')[i]).filter((v): v is number => v !== null && v !== undefined);
      // At least two thirds of the window with readings.
      if (rooms.length >= LIMITS.roomWindowSec / 60 / 1.5) {
        const m = rooms.reduce((a, b) => a + b, 0) / rooms.length;
        if (m < LIMITS.roomMin) return `sensore della VRC 700 in media a ${fmtNum(m, 2)} °C nelle ultime 6 ore (limite ${fmtNum(LIMITS.roomMin, 1)})`;
        if (m >= LIMITS.roomMax) return `sensore della VRC 700 in media a ${fmtNum(m, 2)} °C nelle ultime 6 ore (limite ${fmtNum(LIMITS.roomMax, 1)})`;
      }
    }

    const cycles = detectCycles(
      raw.ts.map((t, i) => ({ ts: t, on: compressorOn({ compressorModulation: col('compressorModulation')[i] ?? null, electricPower: col('electricPower')[i] ?? null }) })),
      MAX_GAP_SEC,
    ).filter((c) => c.start >= from);
    const short = cycles.filter((c) => c.complete && c.end !== undefined && c.end - c.start < LIMITS.shortCycleSec).length;
    if (short >= LIMITS.maxShortCycles) return `${short} cicli sotto i 15 minuti nelle ultime 24 ore`;
    if (cycles.length > LIMITS.maxStarts) return `${cycles.length} avvii del compressore nelle ultime 24 ore`;

    if (now - test.ts >= LIMITS.requestWindowSec) {
      const idx = since(LIMITS.requestWindowSec);
      const requests = idx.map((i) => col('flowSetpoint')[i]).filter((v): v is number => v !== null && v !== undefined && v > 0);
      const outdoors = idx.map((i) => col('outdoorTemp')[i]).filter((v): v is number => v !== null && v !== undefined);
      if (requests.length >= LIMITS.requestWindowSec / 60 / 1.5 && outdoors.length > 0) {
        const median = [...requests].sort((a, b) => a - b)[Math.floor(requests.length / 2)]!;
        const outdoor = outdoors.reduce((a, b) => a + b, 0) / outdoors.length;
        if (median > LIMITS.requestMax && outdoor > LIMITS.requestMinOutdoor) {
          return `mandata richiesta a ${fmtNum(median, 1)} °C (mediana delle ultime 2 ore) con ${fmtNum(outdoor, 1)} °C fuori`;
        }
      }
    }
    return null;
  }

  private async displayChange(test: StoredTest, now: UnixSeconds, current: Record<Setting, SettingValue | null>): Promise<ModulationTestTick> {
    this.update(test, { status: 'done', outcome: 'display', found: current });
    this.d.db.prepare('UPDATE events SET ts_end = ? WHERE id = ?').run(now, test.id);
    this.d.log('warn', 'modulation test: setting changed on the display, stopped', { found: current });
    await this.d.notifier.send('prova della modulazione ambiente: fermata, impostazioni cambiate dal display', [
      `Alle ${time(now, this.tz)} ho trovato impostazioni diverse da quelle della prova, quindi immagino tu le abbia cambiate dal display. Da ora non scrivo più nulla.`,
      '',
      'Adesso la VRC 700 ha:',
      ...START_ORDER.map((s) => `- ${LABELS[s]}: ${fmtSetting(s, current[s])} (prova ${fmtSetting(s, DURING[s])}, prima ${fmtSetting(s, BEFORE[s])})`),
      '',
      'Se vuoi tornare all\'assetto di prima: attivazione ambiente Nessuno, temperatura giorno 17,5 °C, curva 0,20.',
    ].join('\n'));
    return { action: 'stopping', outcome: 'display' };
  }

  // --- restore ----------------------------------------------------------------------------------

  private async stop(test: StoredTest, now: UnixSeconds, outcome: Outcome, reason?: string): Promise<ModulationTestTick> {
    this.update(test, { status: 'restoring', outcome, restoreFrom: now, ...(reason === undefined ? {} : { reason }) });
    this.d.log(outcome === 'completed' ? 'info' : 'warn', 'modulation test: restoring the previous settings', { outcome, reason });
    const result = await this.restore(test, now);
    return result.action === 'restored' ? result : { action: 'stopping', outcome, ...(reason === undefined ? {} : { reason }) };
  }

  private async restore(test: StoredTest, now: UnixSeconds): Promise<ModulationTestTick> {
    const found: Partial<Record<Setting, SettingValue | null>> = { ...test.data.found };
    const errors: string[] = [];
    for (const s of RESTORE_ORDER) {
      const value = await this.read(MESSAGES[s]);
      if (value === null) {
        errors.push(`${LABELS[s]} non leggibile`);
        continue;
      }
      if (same(s, value, BEFORE[s])) continue;
      if (!same(s, value, DURING[s]) && !(s === 'setpoint' && same(s, value, EARLIER_SETPOINT))) {
        // Neither the test value nor the previous one: changed on the display, left alone.
        found[s] = value;
        continue;
      }
      const writes = test.data.restoreWrites ?? 0;
      if (writes >= MAX_RESTORE_WRITES) {
        errors.push(`${LABELS[s]} ancora a ${fmtSetting(s, value)} dopo ${writes} scritture`);
        continue;
      }
      this.update(test, { restoreWrites: writes + 1 });
      const error = await this.writeChecked(s, BEFORE[s]);
      if (error !== null) errors.push(`${LABELS[s]}: ${error}`);
    }
    if (Object.keys(found).length > 0) this.update(test, { found });
    if (errors.length > 0) return this.restoreFailed(test, now, errors.join('; '));

    this.update(test, { status: 'done' });
    this.d.db.prepare('UPDATE events SET ts_end = ? WHERE id = ?').run(now, test.id);
    const outcome = test.data.outcome ?? 'completed';
    this.d.log('info', 'modulation test: previous settings back', { outcome, found });
    if (outcome !== 'completed' || test.data.alerted || Object.keys(found).length > 0) await this.d.notifier.send(...this.restoredMail(test, now));
    return { action: 'restored', outcome };
  }

  private restoredMail(test: StoredTest, now: UnixSeconds): [string, string] {
    const d = test.data;
    const back = `Alle ${time(now, this.tz)} ho rimesso le impostazioni di prima (attivazione ambiente Nessuno, temperatura giorno 17,5 °C, curva 0,20)${d.found && Object.keys(d.found).length > 0 ? ', tranne:' : '.'}`;
    const foundLines = Object.entries(d.found ?? {}).map(([s, v]) => `- ${LABELS[s as Setting]} l'ho trovata a ${fmtSetting(s as Setting, v ?? null)} e non l'ho toccata.`);
    if (d.outcome === 'start_failed') {
      return ['prova della modulazione ambiente: non partita', [`Non sono riuscito ad avviare la prova: ${d.reason ?? 'errore'}.`, back, ...foundLines, 'Non riprovo da solo: ne parliamo.'].join('\n')];
    }
    if (d.outcome === 'stopped') {
      return [
        'prova della modulazione ambiente: interrotta',
        [`Ho interrotto la prova: ${d.reason ?? 'limite superato'}.`, back, ...foundLines, 'Domattina alle 8 ti mando comunque il confronto dei giorni fatti.'].join('\n'),
      ];
    }
    return ['impostazioni della VRC 700 di nuovo a posto', [back, ...foundLines].join('\n')];
  }

  private async restoreFailed(test: StoredTest, now: UnixSeconds, error: string): Promise<ModulationTestTick> {
    this.update(test, { lastError: error });
    this.d.log('error', 'modulation test: previous settings not back', { error });
    const due = test.data.restoreFrom ?? now;
    if (!test.data.alerted && now - due >= RESTORE_ALERT_SEC) {
      this.update(test, { alerted: true });
      await this.d.notifier.send('URGENTE: la VRC 700 è ancora con le impostazioni della prova', [
        `Alle ${time(due, this.tz)} dovevo rimettere le impostazioni di prima, ma non ci riesco (${error}).`,
        'Rimettile dal display della VRC 700: attivazione ambiente Nessuno, temperatura giorno della ZONE 1 17,5 °C, curva 0,20.',
        `Intanto riprovo ogni 5 minuti, fino a ${MAX_RESTORE_WRITES} scritture in tutto; poi controllo soltanto. Ti scrivo quando è tutto a posto.`,
      ].join('\n'));
    }
    return { action: 'restore_failed', error };
  }

  // --- morning email ----------------------------------------------------------------------------

  /** At 8:05, after the daily report: the comparison of yesterday, if it was a test day. */
  async morning(): Promise<{ sent: boolean; reason?: string }> {
    const now = this.clock();
    const test = this.test();
    if (!test || test.data.outcome === 'start_failed') return { sent: false, reason: 'no test' };
    const yesterday = previousDate(localDate(now, this.tz));
    const startDate = localDate(test.ts, this.tz);
    // The last test day: the planned restore at 00:10 belongs to the day before; an early stop to its own day.
    const end = test.tsEnd ?? now;
    const lastDate = end >= test.data.endAt ? localDate(test.data.endAt - START_MINUTE * 60 - 1, this.tz) : localDate(end, this.tz);
    if (yesterday < startDate || yesterday > lastDate) return { sent: false, reason: 'yesterday was not a test day' };
    if (test.data.mailed?.includes(yesterday)) return { sent: false, reason: 'already sent' };

    const base = baseline(this.d.db, startDate, this.tz);
    const days: DayComparison[] = [];
    // Before the adjustment the day temperature was 20.5: the curve request and the deviation use the value in force.
    const adjustedAt = test.data.adjustedAt;
    const settingsAt = (ts: UnixSeconds) => ({ curve: DURING.curve, setpoint: adjustedAt !== undefined && ts < adjustedAt ? EARLIER_SETPOINT : DURING.setpoint });
    for (let d = startDate, i = 1; d <= yesterday; d = nextDate(d), i++) days.push(compareDay(dayMetrics(this.d.db, d, settingsAt, this.tz), i, base));
    const today = days.at(-1)!;
    const finished = test.data.status === 'done' || now >= test.data.endAt;
    const changedThatDay = adjustedAt !== undefined && localDate(adjustedAt, this.tz) === yesterday;
    const setpointLabel = changedThatDay
      ? `${fmtSetting('setpoint', EARLIER_SETPOINT)} fino alle ${time(adjustedAt, this.tz)}, poi ${fmtSetting('setpoint', DURING.setpoint)}`
      : fmtSetting('setpoint', adjustedAt !== undefined && adjustedAt >= today.day.window.end ? EARLIER_SETPOINT : DURING.setpoint);
    const lines = [
      ...describeDay(today, setpointLabel),
      ...(finished ? ['', ...(days.length > 1 ? describeSummary(days) : []), '', this.endLine(test)] : ['', `La prova continua: le impostazioni di prima tornano ${dateTime(test.data.endAt, this.tz)}.`]),
      '',
      'Dimmi cosa segnano i termostati Eurotherm nelle stanze, e se hai acceso la stufa a pellet (quando).',
      '',
      describeBaseline(base),
    ];
    const subject = finished
      ? `prova della modulazione ambiente: giorno ${today.index} di ${TEST_DAYS}, prova finita`
      : `prova della modulazione ambiente: giorno ${today.index} di ${TEST_DAYS}`;
    await this.d.notifier.send(subject, lines.join('\n'));
    // Re-read: a tick may have changed the event while the email was being sent.
    const fresh = this.test() ?? test;
    this.update(fresh, { mailed: [...(fresh.data.mailed ?? []), yesterday] });
    return { sent: true };
  }

  private endLine(test: StoredTest): string {
    const d = test.data;
    if (d.status !== 'done') return `Le impostazioni di prima non sono ancora tornate (${d.lastError ?? 'ripristino in corso'}): continuo a riprovare ogni 5 minuti.`;
    const when = test.tsEnd === null ? '' : ` alle ${time(test.tsEnd, this.tz)} del ${new Intl.DateTimeFormat('it-IT', { timeZone: this.tz, day: 'numeric', month: 'long' }).format(new Date(test.tsEnd * 1000))}`;
    if (d.outcome === 'display') return `La prova si è fermata${when} perché le impostazioni sono state cambiate dal display.`;
    if (d.outcome === 'stopped') return `La prova si è interrotta${when}: ${d.reason ?? 'limite superato'}. Ho rimesso le impostazioni di prima.`;
    return `La prova è finita: ${when.trim() ? `${when.trim()} ` : ''}ho rimesso le impostazioni di prima (Nessuno, 17,5 °C, curva 0,20). Da ora l'app non le scrive più.`;
  }

  // --- helpers ----------------------------------------------------------------------------------

  /** Writes one setting and reads it back; returns the error, or null when the value is confirmed. */
  private async writeChecked(s: Setting, value: SettingValue): Promise<string | null> {
    let error: string | null = null;
    try {
      await this.d.writer.write(s, value);
    } catch (err) {
      error = (err as Error).message;
    }
    const after = await this.read(MESSAGES[s]);
    if (after !== null && same(s, after, value)) return null;
    return error ?? `riletto ${fmtSetting(s, after)} dopo la scrittura`;
  }

  private async readAll(): Promise<Record<Setting, SettingValue | null>> {
    const out = {} as Record<Setting, SettingValue | null>;
    for (const s of START_ORDER) out[s] = await this.read(MESSAGES[s]);
    return out;
  }

  private async read(message: string): Promise<SettingValue | null> {
    try {
      const value = (await this.d.ebusd.read(CIRCUIT, message, 0)).fields['value'];
      return typeof value === 'string' || typeof value === 'number' ? value : null;
    } catch (err) {
      this.d.log('warn', 'modulation test: read failed', { message, error: (err as Error).message });
      return null;
    }
  }

  private test(): StoredTest | null {
    const row = this.d.db.prepare(`SELECT id, ts, ts_end AS tsEnd, data FROM events WHERE kind = 'modulation_test' ORDER BY ts DESC, id DESC LIMIT 1`).get() as
      | { id: number; ts: number; tsEnd: number | null; data: string }
      | undefined;
    return row ? { id: row.id, ts: row.ts, tsEnd: row.tsEnd, data: JSON.parse(row.data) as TestData } : null;
  }

  private update(test: StoredTest, patch: Partial<TestData>): void {
    Object.assign(test.data, patch);
    this.d.db.prepare('UPDATE events SET data = ? WHERE id = ?').run(JSON.stringify(test.data), test.id);
  }
}

/** 00:10 local of the day after the last test day. */
export function endOf(startDate: string, timeZone: string = HOME_TIME_ZONE): UnixSeconds {
  let d = startDate;
  for (let i = 0; i < TEST_DAYS; i++) d = nextDate(d);
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return localToUtc(y, m, day, 0, timeZone) + START_MINUTE * 60;
}

/** Numbers come back from ebusd as floats (0.1 → 0.10000000149): compare with a tolerance. */
function same(s: Setting, a: SettingValue | null, b: SettingValue): boolean {
  if (a === null) return false;
  if (s === 'roomSwitch') return a === b;
  return typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < (s === 'curve' ? 0.005 : 0.05);
}

const fmtNum = (v: number, digits: number) => new Intl.NumberFormat('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);

function fmtSetting(s: Setting, v: SettingValue | null): string {
  if (v === null) return 'n/d';
  if (s === 'roomSwitch') return ({ off: 'Nessuno', modulating: 'Modulazione', thermostat: 'Termostato' } as Record<string, string>)[String(v)] ?? `"${String(v)}"`;
  if (typeof v !== 'number') return `"${v}"`;
  return s === 'curve' ? fmtNum(v, 2) : `${fmtNum(v, 1)} °C`;
}

function time(ts: UnixSeconds, timeZone: string): string {
  return new Intl.DateTimeFormat('it-IT', { timeZone, hour: '2-digit', minute: '2-digit' }).format(new Date(ts * 1000));
}

function dateTime(ts: UnixSeconds, timeZone: string): string {
  const day = new Intl.DateTimeFormat('it-IT', { timeZone, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(ts * 1000));
  return `${day} alle ${time(ts, timeZone)}`;
}

/** The exact commands this writer may send. */
const ALLOWED: Record<Setting, readonly SettingValue[]> = {
  curve: [BEFORE.curve, DURING.curve],
  setpoint: [BEFORE.setpoint, DURING.setpoint],
  roomSwitch: [BEFORE.roomSwitch, DURING.roomSwitch],
};

/**
 * Sends exactly one of six commands to ebusctl (ebusd's TCP command port, reachable only on the Docker
 * network and from the Pi): `write -c 700 Hc1HeatCurve 0.2|0.1`, `write -c 700 Z1DayTemp 17.5|20.0`,
 * `write -c 700 Hc1RoomTempSwitchOn off|modulating`. The encodings were checked with `ebusctl encode`
 * without writing to the bus (6 Dec 2026).
 */
export class EbusctlHeatingWriter implements HeatingWriter {
  private readonly host: string;
  private readonly port: number;
  private readonly timeoutMs: number;

  constructor(host: string, port = 8888, timeoutMs = 15_000) {
    this.host = host;
    this.port = port;
    this.timeoutMs = timeoutMs;
  }

  async write(setting: Setting, value: SettingValue): Promise<void> {
    if (!(setting in ALLOWED) || !ALLOWED[setting].includes(value)) throw new Error(`${String(setting)} = ${String(value)} refused`);
    await ebusctlWrite(this.host, this.port, `write -c ${CIRCUIT} ${MESSAGES[setting]} ${String(value)}`, this.timeoutMs);
  }
}
