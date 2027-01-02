import type { UnixSeconds } from '../analytics/types.ts';
import { parseAreasCommand, type AlarmPowers, type AreasCommand, type AreasOutcome, type AreasRefusal, type GateOutcome } from '../control/alarm.ts';
import type { AlarmView } from '../pyronix/alarm.ts';
import type { AlarmArea, AreaState, PanelView } from '../pyronix/documents.ts';
import type { PyronixFailure } from '../pyronix/protocol.ts';
import type { ScreenButton, ScreenRow } from './watch-screens.ts';

/**
 * The alarm on the watch (PYRONIX_WATCH=on): the gate's button, then the areas, one at a time. The commands are the
 * dashboard's, within the same controller. Nothing is shown that is not live: an area read an hour ago must not
 * pass for the present on a wrist.
 */

export type AlarmCommand = { gate: number } | { areas: AreasCommand };

/** "gate:<output>:press", "area:<id>:set", "area:<id>:force", "area:<id>:unset"; null for anything else. */
export function parseAlarmCommand(text: string): AlarmCommand | null {
  const [, kind, id, what] = /^(area|gate):(\d{1,3}):([a-z]+)$/.exec(text) ?? [];
  if (kind === 'gate') return what === 'press' && Number(id) <= 255 ? { gate: Number(id) } : null;
  if (kind !== 'area' || (what !== 'set' && what !== 'force' && what !== 'unset')) return null;
  const areas = parseAreasCommand({ action: what === 'unset' ? 'unset' : 'set', areas: [Number(id)], force: what === 'force' });
  return areas && { areas };
}

/**
 * After the watch's last look the connection is kept this long: some twenty seconds go into making one, a watch goes
 * dark in less, and whoever raises the wrist again must not start over. Meanwhile the phone's app stays out.
 */
export const WATCH_KEEP_SEC = 120;

/** The screen asks again by itself after this long: soon while connecting, and to follow what happens while live. */
export const askAgainSec = ({ connection }: AlarmView): number | null => (connection === 'connecting' ? 2 : connection === 'live' ? 4 : null);

const FAILURES: Record<PyronixFailure, string> = {
  credentials: 'credenziali rifiutate: aspetta un quarto d’ora',
  busy: "occupata dall'app Pyronix: chiudila e premi Aggiorna",
  notPolling: 'il cloud non la sente: premi Aggiorna tra un minuto',
  expired: 'abbonamento PyronixCloud scaduto',
  offline: 'non raggiunta: premi Aggiorna',
  protocol: 'risposta sconosciuta della centrale',
};

const STATES: Record<AreaState, string> = {
  unset: 'disinserita',
  set: 'inserita',
  alarm: 'IN ALLARME',
  setting: 'inserimento in corso…',
  blocked: 'ora non si può inserire',
  notReady: 'non pronta',
  cancelled: 'inserimento annullato',
};
const TONES: Partial<Record<AreaState, ScreenRow['tone']>> = { set: 'on', setting: 'warn', alarm: 'bad' };

const short = (name: string, most = 20): string => (name.length > most ? `${name.slice(0, most - 1).trimEnd()}…` : name);
/** The first of a list, and how many more: a wrist holds a few. */
const some = (names: readonly string[], most: number, length = 20): string => {
  const more = names.length - most;
  return `${names.slice(0, most).map((n) => short(n, length)).join(', ')}${more > 0 ? ` e ${more === 1 ? 'un altro' : `altri ${more}`}` : ''}`;
};

/** What setting the area anyway would leave out: its inputs not closed, or else the panel's own words. */
function obstacles(area: AlarmArea, { inputs }: PanelView): string[] {
  const open = inputs.filter((i) => i.state !== 'closed' && !i.omitted && i.areas.includes(area.id)).map((i) => i.name);
  return open.length > 0 ? open : area.faults;
}

/** Characters that the two names of a question may take together, for it to fit in three lines on a round screen. */
const NAMES_ROOM = 27;

function areaButton(area: AlarmArea, left: readonly string[]): ScreenButton | null {
  const name = short(area.name, 13);
  const command = `area:${area.id}`;
  if (area.state === null || area.state === 'set' || area.state === 'setting' || area.state === 'alarm') {
    return area.canUnset ? { command: `${command}:unset`, label: 'Disinserisci', tone: 'stop', confirm: `Disinserire ${name}?`, yes: 'Disinserisci', busy: `Disinserisco ${name}…` } : null;
  }
  if (!area.canSet) return null;
  const set = { label: 'Inserisci', tone: 'go', yes: 'Inserisci', busy: `Inserisco ${name}…` } as const;
  if (area.state === 'notReady') return { ...set, command: `${command}:force`, label: 'Inserisci lo stesso', confirm: `Inserire ${name}${left.length > 0 ? ` senza ${some(left, 1, Math.min(20, NAMES_ROOM - name.length))}` : ' lo stesso'}?` };
  return { ...set, command: `${command}:set`, confirm: `Inserire ${name}?`, ...(area.state === 'blocked' ? { off: STATES.blocked } : {}) };
}

function areaRow(area: AlarmArea, panel: PanelView, powers: AlarmPowers): ScreenRow {
  const left = area.state === 'notReady' ? obstacles(area, panel) : [];
  const button = powers.areas && !panel.levels ? areaButton(area, left) : null;
  const state = area.state === null ? 'stato sconosciuto' : STATES[area.state];
  return { title: area.name, detail: left.length > 0 ? `${state}: ${some(left, 3)}` : state, tone: (area.state && TONES[area.state]) ?? 'off', ...(button ? { buttons: [button] } : {}) };
}

/** How long the gate's row says that the command went out: the panel does not say whether anything moved. */
const SENT_SEC = 60;
/** The press that stops the gate must not wait for the answer to the one that moved it. */
const GATE_HOLD_MS = 1000;

/**
 * The gate stands first, in the same place before, while and after connecting, and with one line under its name:
 * a second press, to stop it, must find the button where it was.
 */
export function alarmRows({ connection, failure, panel }: AlarmView, powers: AlarmPowers, gateTs: UnixSeconds | null, now: UnixSeconds): ScreenRow[] {
  const live = connection === 'live' && panel !== null;
  const status = live ? null : connection !== 'off' ? 'mi collego, poi vibro…' : failure ? FAILURES[failure] : 'scollegata: premi Aggiorna';
  const output = panel?.outputs.find((o) => o.id === powers.gate);
  const rows: ScreenRow[] = [];
  if (powers.gate !== null && (output ? output.pulseSec !== null : !live)) {
    rows.push({
      title: output?.name ?? 'Cancello',
      detail: status ?? (gateTs !== null && now - gateTs < SENT_SEC ? 'comando inviato' : 'come il telecomando'),
      tone: failure && !live ? 'warn' : 'off',
      buttons: [{ command: `gate:${powers.gate}:press`, label: 'Aziona', tone: 'go', quick: true, holdMs: GATE_HOLD_MS, ...(status ? { off: status } : {}) }],
    });
  } else if (status) rows.push({ title: 'Centrale', detail: status, tone: failure ? 'warn' : 'off' });
  if (!live) return rows;
  const open = panel.inputs.filter((i) => i.state !== 'closed' && !i.omitted).map((i) => i.name);
  const out = panel.inputs.filter((i) => i.omitted).map((i) => i.name);
  return [
    ...rows,
    ...panel.areas.map((a) => areaRow(a, panel, powers)),
    { title: 'Sensori', detail: open.length > 0 ? `aperti o attivi: ${some(open, 3)}` : 'tutti a riposo', tone: 'off' },
    ...(out.length > 0 ? [{ title: 'Esclusi dall’allarme', detail: some(out, 3), tone: 'warn' } as const] : []),
    ...(panel.faults.length > 0 ? [{ title: 'Guasti', detail: some(panel.faults, 3), tone: 'bad' } as const] : []),
  ];
}

const RECONNECT = 'Centrale scollegata, mi ricollego: riprova tra poco';

/**
 * How a command to an area went, in one line; `late` = no answer yet when the watch had to have one. The line stays
 * while the rows follow the panel: it says what happened, never how the area is.
 */
export function areaOutcome(result: AreasOutcome | AreasRefusal | 'late', { action }: AreasCommand): { done: boolean; message: string } {
  const no = (message: string) => ({ done: false, message });
  switch (result) {
    case 'done':
      return { done: true, message: action === 'set' ? 'Inserimento partito' : 'Disinserimento fatto' };
    case 'already':
      return { done: true, message: 'Era già così' };
    case 'notReady':
      return no("Non inserita: c'è qualcosa di aperto");
    case 'blocked':
      return no('Ora non si può inserire');
    case 'refused':
      return no('La centrale non ha inserito: guarda lo stato');
    case 'unconfirmed':
    case 'late':
      return no('Nessuna conferma: guarda lo stato prima di riprovare');
    case 'notConnected':
      return no(RECONNECT);
    case 'busy':
      return no("C'è già un comando in corso");
    case 'unknownArea':
      return no('Area non trovata');
    case 'notAllowed':
      return no('Il codice utente non può farlo');
    case 'levels':
      return no('Questa centrale si può solo leggere');
  }
}

/** Silence when it went out: a line at the top would move the button from under the finger that wants to stop the gate. */
export function gateOutcome(result: GateOutcome): { done: boolean; message: string } {
  const said: Record<Exclude<GateOutcome, 'sent'>, string> = { notConnected: RECONNECT, notAGate: "L'uscita non è il cancello", tooSoon: '' };
  return { done: result === 'sent' || result === 'tooSoon', message: result === 'sent' ? '' : said[result] };
}
