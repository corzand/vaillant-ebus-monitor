import { compressorOn, type AnalysisColumn } from '../analytics/process-row.ts';
import { HOME_TIME_ZONE } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { RADIATOR_ON_W } from '../tuya/summary.ts';
import type { RequestBlock, RequestResult } from '../control/recirc.ts';
import type { OverviewAnswer, Problem } from './overview.ts';

/**
 * `/api/watch`: the home on the wrist, for the Zepp OS app in `watch/`. GET reads; POST gives the only
 * command the watch has, hot water now, and answers with the home after it.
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
}

/** The command on offer, with its words. */
export interface WatchAction {
  label: string;
  /** Asked on the screen before sending it. */
  confirm: string;
  /** Why it cannot be given now, shown in place of the button; absent: it can. */
  off?: string;
}

export interface WatchAnswer {
  /** Version of this format; the app refuses one it does not know. */
  v: 1;
  /** Time of day of the answer, "14:32". */
  at: string;
  rows: WatchRow[];
  /** Hot water now; absent when the app cannot switch the pump. */
  action?: WatchAction;
  /** After a command: how it went. */
  outcome?: { done: boolean; message: string };
}

/** The body of the POST. */
export const HOT_WATER = 'hot_water';

/** What the overview does not carry. */
export interface WatchExtras {
  /** The recirculation routine; null = not available. */
  recirc: { enabled: boolean; running: boolean; pipeTemp: number | null; stuck: boolean; request: { block: RequestBlock | null; waitSec: number } } | null;
  /** The bathroom's temperature, null when old or not read. */
  bathTemp: number | null;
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
const timeOf = (ts: UnixSeconds) => clock.format(new Date(ts * 1000));

/** Why hot water cannot be asked now, or could not. */
function blockText(block: RequestBlock, { pipeTemp, request }: NonNullable<WatchExtras['recirc']>): string {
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
      return `Pausa tra due giri: ancora ${Math.max(1, Math.ceil(request.waitSec / 60))} min`;
  }
}

function outcomeOf(result: RequestResult | 'late', recirc: NonNullable<WatchExtras['recirc']>): { done: boolean; message: string } {
  if (result === 'started') return { done: true, message: 'Pompa accesa: acqua calda in 2–4 minuti' };
  if (result === 'failed') return { done: false, message: 'La presa della pompa non risponde' };
  if (result === 'late') return { done: false, message: 'La presa tarda a rispondere: aggiorna tra poco' };
  return { done: false, message: blockText(result, recirc) };
}

/** `promise`, or `late` when it takes longer than `ms`: the watch waits only so long (the work goes on). */
export async function orLate<T>(promise: Promise<T>, ms: number): Promise<T | 'late'> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** `result`: of the hot water just asked, if it was. */
export function watchAnswer(o: OverviewAnswer, extras: WatchExtras, result?: RequestResult | 'late'): WatchAnswer {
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

  if (extras.recirc) {
    const { enabled, running, pipeTemp, stuck } = extras.recirc;
    rows.push({
      label: 'Tubo acqua calda',
      value: degrees(pipeTemp),
      detail: stuck ? 'pompa non si spegne' : running ? 'pompa accesa' : enabled ? 'pompa ferma' : 'routine spenta',
      tone: stuck ? 'bad' : running ? 'on' : 'off',
    });
  }

  if (extras.bathTemp !== null || o.radiator) {
    const { powerW = null, on: relay = null } = o.radiator ?? {};
    const heating = powerW !== null && powerW >= RADIATOR_ON_W;
    rows.push({
      label: 'Bagno',
      value: degrees(extras.bathTemp),
      ...(o.radiator ? { detail: heating ? 'termosifone che scalda' : powerW === null ? 'termosifone: nessun dato' : relay === false ? 'termosifone spento' : 'termosifone fermo' } : {}),
      tone: heating ? 'on' : 'off',
    });
  }

  rows.push({ label: 'Esterna', value: degrees(reading?.['outdoorTemp']), tone: 'off' });

  const { recirc } = extras;
  return {
    v: 1,
    at: timeOf(o.now),
    rows,
    ...(recirc
      ? {
          action: {
            label: 'Acqua calda adesso',
            confirm: 'Accendo la pompa del ricircolo?',
            ...(recirc.request.block ? { off: blockText(recirc.request.block, recirc) } : {}),
          },
        }
      : {}),
    ...(recirc && result ? { outcome: outcomeOf(result, recirc) } : {}),
  };
}
