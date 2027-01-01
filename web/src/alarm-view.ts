/** The alarm in the "Casa" section: what the panel says, in the page's words. Pure: the tests import this file directly. */

export interface AlarmArea {
  id: number;
  name: string;
  state: 'unset' | 'set' | 'alarm' | 'setting' | 'blocked' | 'notReady' | 'cancelled' | null;
  faults: string[];
}

export interface AlarmInput {
  id: number;
  name: string;
  state: 'closed' | 'open' | 'problem' | null;
  omitted: boolean;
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
  | { available: true; locked: false; connection: 'off' | 'connecting' | 'live'; failure: Failure | null; panel: Panel | null; readTs: number | null };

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
