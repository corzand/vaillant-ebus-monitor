/** The alarm in the "Casa" section: what the panel says, in the page's words. Pure: the tests import this file directly. */

export interface AlarmArea {
  id: number;
  name: string;
  state: 'unset' | 'set' | 'alarm' | 'setting' | 'blocked' | 'notReady' | 'cancelled' | null;
  faults: string[];
  canSet: boolean;
  canUnset: boolean;
}

export interface AlarmInput {
  id: number;
  name: string;
  state: 'closed' | 'open' | 'problem' | null;
  omitted: boolean;
  areas: number[];
}

export interface AlarmOutput {
  id: number;
  name: string;
}

export interface Panel {
  levels: boolean;
  areas: AlarmArea[];
  inputs: AlarmInput[];
  outputs: AlarmOutput[];
  faults: string[];
}

export type Failure = 'credentials' | 'busy' | 'notPolling' | 'expired' | 'offline' | 'protocol';

export type AlarmAnswer =
  | { available: false }
  | { available: true; locked: true }
  | { available: true; locked: false; areasControl: boolean; gateOutput: number | null; connection: 'off' | 'connecting' | 'live'; failure: Failure | null; panel: Panel | null; readTs: number | null };

const AREA: Record<NonNullable<AlarmArea['state']>, string> = {
  unset: 'Disinserita',
  set: 'Inserita',
  alarm: 'IN ALLARME',
  setting: 'Inserimento in corso',
  blocked: 'Non inseribile',
  notReady: 'Disinserita, non pronta',
  cancelled: 'Inserimento annullato',
};

export const describeArea = (state: AlarmArea['state']): string => (state ? AREA[state] : 'Stato sconosciuto');

const FAILURE: Record<Failure, string> = {
  credentials: 'La centrale ha rifiutato le credenziali: controlla password app e codice utente nel file .env. Riprova tra un quarto d’ora',
  busy: "La centrale è occupata: qualcuno è collegato con l'app Pyronix",
  notPolling: 'Il cloud Pyronix non sente la centrale: riprova tra un minuto',
  expired: "L'abbonamento PyronixCloud della centrale è scaduto",
  offline: 'Collegamento al cloud Pyronix non riuscito',
  protocol: 'La centrale ha risposto in un modo che l’app non conosce',
};

export const describeFailure = (failure: Failure): string => FAILURE[failure];

/** What is open or in trouble now, the inputs left out included: a closed home says so in one line. */
export function describeInputs(inputs: readonly AlarmInput[]): { text: string; names: string[] } {
  const open = inputs.filter((i) => i.state !== 'closed');
  if (open.length === 0) return { text: inputs.length > 0 ? 'Tutti i sensori a riposo' : 'Nessun sensore', names: [] };
  return { text: open.length === 1 ? 'Un sensore aperto o attivo' : `${open.length} sensori aperti o attivi`, names: open.map((i) => (i.state === 'open' ? i.name : `${i.name} (${i.state === 'problem' ? 'guasto' : 'stato sconosciuto'})`)) };
}

/** The inputs that do not guard now: left out when an area was set, as the phone's app does with what is open. */
export const leftOut = (inputs: readonly AlarmInput[]): string[] => inputs.filter((i) => i.omitted).map((i) => i.name);

export type AreasAction = 'set' | 'unset';
export type AreasOutcome = 'done' | 'already' | 'notReady' | 'blocked' | 'refused' | 'unconfirmed';

/** Of the chosen areas, those that the command would change and that the app's user may change. */
export function affected(action: AreasAction, areas: readonly AlarmArea[], chosen: readonly number[]): AlarmArea[] {
  const on = (a: AlarmArea): boolean => a.state === 'set' || a.state === 'setting' || a.state === 'alarm';
  return areas.filter((a) => chosen.includes(a.id) && (action === 'set' ? a.canSet && !on(a) && a.state !== 'blocked' : a.canUnset && (on(a) || a.state === null)));
}

const list = new Intl.ListFormat('it-IT', { type: 'conjunction' });

export const question = (action: AreasAction, areas: readonly AlarmArea[]): string => `${action === 'set' ? 'Inserire' : 'Disinserire'} ${list.format(areas.map((a) => a.name))}?`;

export const needsForce = (areas: readonly AlarmArea[]): boolean => areas.some((a) => a.state === 'notReady');

/** What would be left out by setting these areas anyway: the inputs not closed, or else the panel's own words. */
export function obstacles(areas: readonly AlarmArea[], inputs: readonly AlarmInput[]): string[] {
  const open = inputs.filter((i) => i.state !== 'closed' && !i.omitted && i.areas.some((id) => areas.some((a) => a.id === id)));
  return open.length > 0 ? open.map((i) => i.name) : [...new Set(areas.flatMap((a) => a.faults))];
}

/** Each says whether the command went out, and never that it worked when the panel has not said so. */
export function describeOutcome(outcome: AreasOutcome, action: AreasAction): string {
  switch (outcome) {
    case 'done':
      return action === 'set' ? 'La centrale ha accettato: resta sulla pagina finché leggi «Inserita»' : 'Disinserimento confermato dalla centrale';
    case 'already':
      return 'Era già così: nessun comando inviato';
    case 'notReady':
      return "C'è qualcosa di aperto: nessun comando inviato";
    case 'blocked':
      return 'La centrale dice che ora non si può inserire: nessun comando inviato';
    case 'refused':
      return 'La centrale non ha inserito tutte le aree: controlla lo stato di ognuna';
    case 'unconfirmed':
      return 'La centrale non ha confermato, ma il comando può aver avuto effetto: controlla lo stato prima di riprovare';
  }
}

const clock = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long' });

/** How old the picture is: an alarm read yesterday must not pass for today's. */
export function describeReading(connection: 'off' | 'connecting' | 'live', readTs: number | null, now: number): string {
  if (connection === 'live') return 'In diretta dalla centrale';
  if (readTs === null) return connection === 'connecting' ? 'Collegamento alla centrale…' : 'Non ancora letto';
  const [then, today] = [new Date(readTs * 1000), new Date(now * 1000)];
  const when = then.toDateString() === today.toDateString() ? `alle ${clock.format(then)}` : `${day.format(then)} alle ${clock.format(then)}`;
  return `${connection === 'connecting' ? 'Collegamento alla centrale… ' : ''}Com'era ${when}`;
}
