import { compressorOn, type AnalysisColumn } from '../analytics/process-row.ts';
import { HOME_TIME_ZONE } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { RADIATOR_ON_W } from '../tuya/summary.ts';
import type { RadiatorBlock } from '../control/radiator.ts';
import type { RequestBlock } from '../control/recirc.ts';
import type { OverviewAnswer, Problem } from './overview.ts';
import { HEAT_MIN, type CommandResult, type WatchCommand } from './watch-commands.ts';
import type { WatchScreen } from './watch-screens.ts';

/**
 * `/api/watch`: the home on the wrist, for the Zepp OS app in `watch/`. GET reads; POST gives one of the
 * few commands the watch has (watch-commands.ts) and answers with the home after it.
 *
 * The rows arrive ready to draw: the watch app only paints them, so what it shows changes with a
 * deploy, without installing it again. Short texts: they cross Bluetooth and fit a round screen.
 */

/** How a row is coloured: working now, at rest, or something to look at. */
export type WatchTone = 'on' | 'off' | 'warn' | 'bad';

export interface WatchRow {
  label: string;
  value: string;
  detail?: string;
  tone: WatchTone;
  /** The command that goes with it, inside its card. */
  button?: WatchButton;
}

/**
 * A command on offer, with all its words: the app shows it and sends `command` back, knowing nothing else
 * of it. So new ones come with a deploy.
 */
export interface WatchButton {
  command: WatchCommand;
  label: string;
  /** Its colour: something starts, something stops, or neither. */
  tone: 'go' | 'stop' | 'plain';
  /** Asked on the screen before sending, with the word that confirms; absent: one touch is enough. */
  confirm?: string;
  yes?: string;
  /** Shown while it is on its way. */
  busy: string;
  /** Why it cannot be given now: the button stays, grey, with this below. Absent: it can. */
  off?: string;
}

export interface WatchAnswer {
  /** Version of this format; the app refuses one it does not know. */
  v: 1;
  /** Time of day of the answer, "14:32". */
  at: string;
  /** Which screen this is and all there are, in the order of the swipes (watch-screens.ts); absent: it is alone. */
  screen?: WatchScreen;
  screens?: WatchScreen[];
  /** Above the rows: hot water. Absent when the app cannot switch the pump. */
  button?: WatchButton;
  rows: WatchRow[];
  /** After a command: how it went. */
  outcome?: { done: boolean; message: string };
  /**
   * A question to show as a notification, with the app closed; the app knows its two answers. The same `id`
   * is the same question. Absent: none, and one shown before is taken away.
   */
  notice?: { id: string; title: string; text: string };
  /** In how many seconds to look again for a `notice`; absent: there are no questions here. */
  checkSec?: number;
}

/** What the overview does not carry. */
export interface WatchExtras {
  /** The recirculation routine; null = not available. */
  recirc: { enabled: boolean; running: boolean; byWatch: boolean; pipeTemp: number | null; stuck: boolean; request: { block: RequestBlock | null; waitSec: number } } | null;
  /** The electric radiator's routine, `offTs` its last "off"; null = not available. */
  radiator: { running: boolean; boostUntil: UnixSeconds | null; target: number; block: RadiatorBlock | null; offTs: UnixSeconds | null } | null;
  /** The "away" switch, and whether the household was asked if it is at home; null = there is none. */
  away: { outSince: UnixSeconds | null; asked: { ts: UnixSeconds; lastSeen: UnixSeconds | null } | null; checkSec?: number | undefined } | null;
  /** The bathroom's temperature, null when old or not read. */
  bathTemp: number | null;
}

export interface CommandOutcome {
  command: WatchCommand;
  result: CommandResult;
}

/** A bus reading older than this is not "now". */
export const PROCESS_OLD_SEC = 10 * 60;
/** The water heater is heating above this power (as in the dashboard). */
const DHW_ON_W = 150;

const PROBLEMS: Record<Exclude<Problem['kind'], 'anomaly' | 'plug'>, { text: string; tone: 'warn' | 'bad' }> = {
  bus_down: { text: 'bus eBUS fermo', tone: 'bad' },
  stale: { text: 'dati della pompa vecchi', tone: 'warn' },
  clock: { text: 'ora del Pi da sincronizzare', tone: 'warn' },
  flush: { text: 'errore del database', tone: 'bad' },
  solar_unauthorized: { text: 'SolarEdge non autorizzato', tone: 'warn' },
  solar_stale: { text: 'SolarEdge fermo', tone: 'warn' },
};

const ANOMALIES: Record<string, string> = {
  short_cycle: 'ciclo corto',
  high_delta_t: 'salto termico alto',
  flow_above_request: 'mandata troppo alta',
  running_above_shutdown: 'compressore acceso col caldo',
  heater_on: 'resistenza accesa',
  controller_error: 'errore della centralina',
};

const PLUGS = { dhw: 'presa bollitore muta', recirc: 'presa ricircolo muta', radiator: 'Shelly termosifone muto' } as const;

function problem(p: Problem): { text: string; tone: 'warn' | 'bad' } {
  if (p.kind === 'anomaly') return { text: ANOMALIES[p.anomaly] ?? 'anomalia', tone: 'warn' };
  if (p.kind === 'plug') return { text: PLUGS[p.device], tone: 'warn' };
  return PROBLEMS[p.kind];
}

const number = (v: number, digits: number) => v.toLocaleString('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const degrees = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${number(v, 1)} °C`);
const kwh = (v: number) => `${number(v, 1)} kWh`;
const kw = (v: number) => `${number(v, 2)} kW`;

const clock = new Intl.DateTimeFormat('it-IT', { timeZone: HOME_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const timeOf = (ts: UnixSeconds) => clock.format(new Date(ts * 1000));
const day = new Intl.DateTimeFormat('it-IT', { timeZone: HOME_TIME_ZONE, day: '2-digit', month: '2-digit' });

type Recirc = NonNullable<WatchExtras['recirc']>;
type Radiator = NonNullable<WatchExtras['radiator']>;

/** Why hot water cannot be asked now, or could not. */
function pumpBlock(block: RequestBlock, { pipeTemp, request }: Recirc): string {
  switch (block) {
    case 'off':
      return 'Routine del ricircolo spenta';
    case 'stuck':
      return 'La pompa non si spegne: controlla la presa';
    case 'running':
      return 'La pompa è già accesa';
    case 'warm':
      return pipeTemp === null ? 'Il tubo è già caldo' : `Il tubo è già caldo: ${degrees(pipeTemp)}`;
    case 'pause':
      return `In pausa per altri ${Math.max(1, Math.ceil(request.waitSec / 60))} min`;
  }
}

function pumpButton(recirc: Recirc): WatchButton {
  if (recirc.byWatch) return { command: 'hot_water_stop', label: 'Ferma la pompa', tone: 'stop', busy: 'Spengo la pompa…' };
  const { block } = recirc.request;
  return {
    command: 'hot_water',
    label: 'Acqua calda adesso',
    tone: 'go',
    confirm: 'Accendo la pompa del ricircolo?',
    yes: 'Accendi',
    busy: 'Accendo la pompa…',
    ...(block ? { off: pumpBlock(block, recirc) } : {}),
  };
}

/** Why the radiator cannot be asked to heat now, or could not. */
function radiatorBlock(block: RadiatorBlock, { target }: Radiator): string {
  switch (block) {
    case 'off':
      return 'Routine del termosifone spenta';
    case 'running':
      return 'Il termosifone è già acceso';
    case 'long':
      return 'Spento dopo 90 minuti: controlla il sensore';
    case 'no_temp':
      return 'Manca la temperatura del bagno';
    case 'warm':
      return `Bagno già ai ${degrees(target)} impostati`;
  }
}

function radiatorButton(radiator: Radiator): WatchButton {
  if (radiator.boostUntil !== null) return { command: 'radiator_stop', label: 'Ferma', tone: 'stop', busy: 'Spengo il termosifone…' };
  const { block } = radiator;
  return {
    command: 'radiator',
    label: `Scalda ${HEAT_MIN} min`,
    tone: 'go',
    confirm: `Scaldo il bagno per ${HEAT_MIN} minuti?`,
    yes: 'Scalda',
    busy: 'Accendo il termosifone…',
    ...(block ? { off: radiatorBlock(block, radiator) } : {}),
  };
}

function outcomeOf({ command, result }: CommandOutcome, { recirc, radiator }: WatchExtras): { done: boolean; message: string } {
  const yes = (message: string) => ({ done: true, message });
  const no = (message: string) => ({ done: false, message });
  if (result === 'late') return no('Tarda a rispondere: aggiorna tra poco');
  switch (command) {
    case 'hot_water':
      if (result === 'started') return yes('Pompa accesa: acqua calda in 2–4 minuti');
      return no(result === 'failed' || !recirc ? 'La presa della pompa non risponde' : pumpBlock(result as RequestBlock, recirc));
    case 'hot_water_stop':
      if (result === 'stopped') return yes('Pompa spenta');
      return no(result === 'stuck' ? 'La pompa non si spegne: continuo a provare' : 'La pompa si era già fermata');
    case 'radiator':
      if (result === 'started') return yes(`Termosifone acceso${radiator?.boostUntil ? `, al massimo fino alle ${timeOf(radiator.boostUntil)}` : ''}`);
      return no(result === 'failed' || !radiator ? 'Il termosifone non risponde' : radiatorBlock(result as RadiatorBlock, radiator));
    case 'radiator_stop':
      if (result === 'stopped') return yes('Termosifone spento');
      return no(result === 'failed' ? 'Il termosifone non risponde: continuo a provare' : 'Il termosifone si era già fermato');
    case 'going_out':
      return result === 'done' ? yes('Fuori casa: il termosifone non scalda') : no('La ciabatta non risponde');
    case 'back_home':
      return result === 'done' ? yes('In casa: il termosifone segue gli orari') : no('La ciabatta non risponde');
  }
}

/** Since when, short: the time today, the day too before. */
const sinceText = (ts: UnixSeconds, now: UnixSeconds) => (day.format(ts * 1000) === day.format(now * 1000) ? `dalle ${timeOf(ts)}` : `dal ${day.format(ts * 1000)}, ${timeOf(ts)}`);

function presenceRow(outSince: UnixSeconds | null, now: UnixSeconds, leave = 'Usciamo'): WatchRow {
  if (outSince === null) return { label: 'Presenza', value: 'In casa', tone: 'off', button: { command: 'going_out', label: leave, tone: 'plain', busy: 'Segno che siete fuori…' } };
  return { label: 'Presenza', value: 'Fuori casa', detail: sinceText(outSince, now), tone: 'off', button: { command: 'back_home', label: 'Siamo tornati', tone: 'plain', busy: 'Segno che siete in casa…' } };
}

/** `outcome`: of the command just given, if there was one. */
export function watchAnswer(o: OverviewAnswer, extras: WatchExtras, outcome?: CommandOutcome): WatchAnswer {
  const { recirc, radiator, away } = extras;
  const rows: WatchRow[] = [];

  // Problems first, and only when there are any.
  if (o.problems.length > 0) {
    const views = o.problems.map(problem);
    rows.push({
      label: 'Attenzione',
      value: views.length === 1 ? '1 avviso' : `${views.length} avvisi`,
      detail: views.slice(0, 2).map((p) => p.text).join(' · ') + (views.length > 2 ? '…' : ''),
      tone: views.some((p) => p.tone === 'bad') ? 'bad' : 'warn',
    });
  }

  // A question waits for its answer, one of two buttons in two cards.
  let notice: WatchAnswer['notice'];
  if (away?.asked) {
    const { ts, lastSeen } = away.asked;
    const quiet = lastSeen === null ? 'nessun movimento in bagno' : `nessun movimento ${sinceText(lastSeen, o.now)}`;
    notice = { id: String(ts), title: 'Siete in casa?', text: `Il termosifone scalda il bagno: ${quiet}.` };
    rows.push(
      {
        label: 'Domanda',
        value: 'Siete in casa?',
        detail: quiet,
        tone: 'warn',
        button: { command: 'back_home', label: 'Siamo in casa', tone: 'go', busy: 'Segno che siete in casa…' },
      },
      presenceRow(away.outSince, o.now, 'Siamo fuori'),
    );
  }

  // Then what can be commanded, close at hand.
  if (recirc) {
    const { enabled, running, pipeTemp, stuck } = recirc;
    rows.push({
      label: 'Tubo acqua calda',
      value: degrees(pipeTemp),
      detail: stuck ? 'pompa non si spegne' : running ? 'pompa accesa' : enabled ? 'pompa ferma' : 'routine spenta',
      tone: stuck ? 'bad' : running ? 'on' : 'off',
    });
  }

  if (extras.bathTemp !== null || o.radiator || radiator) {
    const { powerW = null, on: relay = null, lastReadingTs = null } = o.radiator ?? {};
    // The plug is read once a minute: what it drew before our own "off" is not "now".
    const fresh = !radiator || radiator.offTs === null || (lastReadingTs !== null && lastReadingTs > radiator.offTs);
    const heating = fresh && powerW !== null && powerW >= RADIATOR_ON_W;
    const lit = heating || Boolean(radiator?.running);
    const until = radiator?.boostUntil ? ` fino alle ${timeOf(radiator.boostUntil)}` : '';
    rows.push({
      label: 'Bagno',
      value: degrees(extras.bathTemp),
      ...(o.radiator || radiator
        ? { detail: lit ? (until ? `scalda${until}` : 'termosifone che scalda') : until ? `termosifone pronto${until}` : powerW === null ? 'termosifone: nessun dato' : relay === false ? 'termosifone spento' : 'termosifone fermo' }
        : {}),
      tone: lit ? 'on' : 'off',
      ...(radiator ? { button: radiatorButton(radiator) } : {}),
    });
  }

  if (away && !away.asked) rows.push(presenceRow(away.outSince, o.now));

  // Heat pump: the last reading only while it is recent.
  const reading = o.process && o.process.ts !== null && o.now - o.process.ts <= PROCESS_OLD_SEC ? o.process.values : null;
  const on = reading ? compressorOn(reading as Partial<Record<AnalysisColumn, number | null>>) : null;
  const power = reading?.['electricPower'];
  const heatToday = o.heatPump.today.electricKwh ?? o.heatPump.today.compressorKwh;
  rows.push({
    label: 'Pompa di calore',
    value: on === null ? 'Nessun dato' : !on ? 'Ferma' : typeof power === 'number' ? kw(power) : 'In funzione',
    detail: [reading ? `mandata ${degrees(reading['flowTemp'])}` : '', heatToday === null ? '' : `oggi ${kwh(heatToday)}`].filter(Boolean).join(' · '),
    tone: on === null ? 'warn' : on ? 'on' : 'off',
  });

  if (o.house) {
    const { today, until } = o.house;
    rows.push({
      label: 'Fotovoltaico oggi',
      value: today ? kwh(today.pvKwh) : '—',
      detail: today && until !== null ? `casa ${kwh(today.houseKwh)} · alle ${timeOf(until)}` : 'dati non ancora arrivati',
      tone: today && today.pvKwh >= 0.05 ? 'on' : 'off',
    });
  }

  if (o.dhw) {
    const { powerW, todayKwh } = o.dhw;
    const heating = powerW !== null && powerW >= DHW_ON_W;
    rows.push({
      label: 'Bollitore',
      value: powerW === null ? 'Nessun dato' : heating ? kw(powerW / 1000) : 'Fermo',
      detail: `oggi ${kwh(todayKwh)}`,
      tone: powerW === null ? 'warn' : heating ? 'on' : 'off',
    });
  }

  rows.push({ label: 'Esterna', value: degrees(reading?.['outdoorTemp']), tone: 'off' });

  return {
    v: 1,
    at: timeOf(o.now),
    ...(recirc ? { button: pumpButton(recirc) } : {}),
    rows,
    ...(outcome ? { outcome: outcomeOf(outcome, extras) } : {}),
    ...(notice ? { notice } : {}),
    ...(away?.checkSec === undefined ? {} : { checkSec: away.checkSec }),
  };
}
