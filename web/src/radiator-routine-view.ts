/** The electric radiator's routine in Riscaldamento: its settings as the form shows them, its state and its events in words. Pure: the root tests load it. */
import { clockOf, minuteOf } from './recirc-view.ts';

export interface HeatingWindow {
  fromMin: number;
  /** Up to 1440, midnight. */
  toMin: number;
  /** True: warm before people get up; false: only with somebody at home. */
  ahead: boolean;
}

export interface RadiatorSettings {
  enabled: boolean;
  target: number;
  hysteresis: number;
  workdays: HeatingWindow[];
  holidays: HeatingWindow[];
  awaySec: number;
  presentSec: number;
}

export type NumberKey = 'target' | 'hysteresis' | 'awaySec' | 'presentSec';
export type DayKey = 'workdays' | 'holidays';

export interface RoutineStatus {
  enabled: boolean;
  running: { start: number; reason: string; tempStart: number; sec: number } | null;
  idle: string | null;
  window: HeatingWindow | null;
  boostUntil: number | null;
  temp: number | null;
  lastMotion: number | null;
  /** Since when the household has said it is out; null when it is in. */
  outSince: number | null;
  failing: boolean;
}

/** GET /api/radiator/routine. */
export interface RoutineAnswer {
  /** False: the app runs without RADIATOR_CONTROL=on, the routine cannot switch the Shelly. */
  available: boolean;
  settings: RadiatorSettings;
  defaults: RadiatorSettings;
  limits: Record<NumberKey, [number, number]>;
  maxWindows: number;
  status: RoutineStatus | null;
}

export interface Field {
  key: NumberKey;
  label: string;
  unit: string;
  /** Seconds (or degrees) per unit shown. */
  scale: number;
  step: number;
  hint: string;
}

export const FIELDS: readonly Field[] = [
  { key: 'target', label: 'Temperatura del bagno', unit: '°C', scale: 1, step: 0.5, hint: 'Misurata dal sensore Hue: a questa temperatura si spegne.' },
  { key: 'hysteresis', label: 'Riparte quando scende di', unit: '°C', scale: 1, step: 0.1, hint: 'Più è alto, meno si accende e si spegne.' },
  { key: 'awaySec', label: 'Casa vuota dopo', unit: 'ore', scale: 3600, step: 1, hint: 'Senza movimento in bagno per tanto, non scalda in nessuna fascia.' },
  { key: 'presentSec', label: 'Qualcuno in casa se visto da meno di', unit: 'ore', scale: 3600, step: 1, hint: 'Vale per le fasce che aspettano qualcuno.' },
];

export const DAYS: readonly { key: DayKey; label: string }[] = [
  { key: 'workdays', label: 'Lunedì–venerdì' },
  { key: 'holidays', label: 'Sabato, domenica e feste' },
];

/** A window as its row in the form. */
export interface WindowRow {
  from: string;
  to: string;
  ahead: boolean;
}

export interface RoutineForm {
  numbers: Record<NumberKey, number | null | undefined>;
  workdays: WindowRow[];
  holidays: WindowRow[];
}

// A time field cannot say 24:00: midnight as an end is 00:00.
const toRow = (w: HeatingWindow): WindowRow => ({ from: clockOf(w.fromMin), to: clockOf(w.toMin % 1440), ahead: w.ahead });

export function toForm(s: RadiatorSettings): RoutineForm {
  return {
    numbers: Object.fromEntries(FIELDS.map((f) => [f.key, s[f.key] / f.scale])) as Record<NumberKey, number>,
    workdays: s.workdays.map(toRow),
    holidays: s.holidays.map(toRow),
  };
}

/** The rows as windows in order; null when one is not complete, ends before it starts or overlaps another. */
export function windowsOf(rows: readonly WindowRow[]): HeatingWindow[] | null {
  const windows: HeatingWindow[] = [];
  for (const r of rows) {
    const fromMin = minuteOf(r.from);
    const toMin = minuteOf(r.to);
    if (fromMin === null || toMin === null) return null;
    windows.push({ fromMin, toMin: toMin === 0 ? 1440 : toMin, ahead: r.ahead });
  }
  windows.sort((a, b) => a.fromMin - b.fromMin);
  return windows.every((w, i) => w.fromMin < w.toMin && (i === 0 || w.fromMin >= windows[i - 1]!.toMin)) ? windows : null;
}

/** The form in the app's units, without the switch; null while something in it is not valid. */
export function fromForm(form: RoutineForm, limits: Record<NumberKey, [number, number]>): Omit<RadiatorSettings, 'enabled'> | null {
  const numbers: Partial<Record<NumberKey, number>> = {};
  for (const f of FIELDS) {
    const shown = form.numbers[f.key];
    if (shown === null || shown === undefined || !Number.isFinite(shown)) return null;
    const value = f.scale === 1 ? shown : Math.round(shown * f.scale);
    if (value < limits[f.key][0] || value > limits[f.key][1]) return null;
    numbers[f.key] = value;
  }
  const workdays = windowsOf(form.workdays);
  const holidays = windowsOf(form.holidays);
  return workdays && holidays ? { ...(numbers as Record<NumberKey, number>), workdays, holidays } : null;
}

export const sameSettings = (a: Omit<RadiatorSettings, 'enabled'>, b: Omit<RadiatorSettings, 'enabled'>): boolean =>
  [...FIELDS.map((f) => f.key), ...DAYS.map((d) => d.key)].every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

const degrees = (t: number) => `${t.toLocaleString('it-IT', { maximumFractionDigits: 1 })} °C`;

const sinceLabel = (sec: number): string => (sec < 3600 ? `${Math.max(1, Math.floor(sec / 60))} min` : sec < 7200 ? 'un’ora' : `${Math.floor(sec / 3600)} ore`);

/** What the routine is doing, for its card. */
export function routineState(s: RoutineStatus, settings: RadiatorSettings, now: number, clock: (ts: number) => string): { value: string; sub: string; tone: 'on' | 'warn' | undefined } {
  if (!s.enabled) return { value: 'spenta', sub: 'il termosifone resta come lo lasci dallo Shelly', tone: undefined };
  if (s.running) {
    const minutes = Math.floor(s.running.sec / 60);
    return { value: 'scalda', sub: `da ${minutes < 1 ? 'meno di un minuto' : `${minutes} min`}, fino a ${degrees(settings.target)}${s.boostUntil ? ` o alle ${clock(s.boostUntil)}` : ''}`, tone: 'on' };
  }
  const hours = (sec: number) => `${Math.round(sec / 3600)} ore`;
  const seen = s.lastMotion === null ? 'mai visto nessuno in bagno' : `ultimo movimento in bagno ${hours(now - s.lastMotion)} fa`;
  switch (s.idle) {
    case 'warm':
      return { value: 'in attesa', sub: `caldo abbastanza: riparte sotto ${degrees(settings.target - settings.hysteresis)}`, tone: undefined };
    case 'out':
      return { value: 'siete fuori', sub: `da ${sinceLabel(now - (s.outSince ?? now))}: riprende quando lo dite, o con un movimento in bagno`, tone: undefined };
    case 'away':
      return { value: 'casa vuota', sub: seen, tone: undefined };
    case 'nobody':
      return { value: 'aspetta qualcuno', sub: seen, tone: undefined };
    case 'by_hand':
      return { value: 'ferma', sub: 'spento a mano: riprende dalla prossima fascia', tone: undefined };
    case 'long':
      return { value: 'ferma', sub: 'ha scaldato 90 minuti senza arrivare alla temperatura: riprende dalla prossima fascia', tone: 'warn' };
    case 'pause':
      return { value: 'in pausa', sub: 'riparte tra qualche minuto', tone: undefined };
    case 'no_temp':
      return { value: 'ferma', sub: 'manca la temperatura del bagno', tone: 'warn' };
    default:
      return { value: 'attiva', sub: 'ora è fuori orario', tone: undefined };
  }
}

/** Why a run of the routine ended (event radiator_auto, data.stop). */
export function radiatorStop(stop: string): string {
  switch (stop) {
    case 'warm':
      return 'temperatura raggiunta';
    case 'hours':
      return 'fine dell’orario';
    case 'out':
      return 'siete usciti';
    case 'away':
    case 'nobody':
      return 'nessuno in casa';
    case 'no_temp':
      return 'temperatura mancante';
    case 'long':
      return 'limite di 90 minuti';
    case 'altrove':
      return 'spento a mano';
    case 'watch':
      return 'fermato dall’orologio';
    case 'disattivata':
      return 'routine spenta';
    case 'timer':
      return 'spento dal timer dello Shelly';
    case 'app':
      return 'riavvio dell’app';
    default:
      return stop;
  }
}

/** One line for a run of the routine (event radiator_auto), after its time: how long, the temperatures and why it ended. */
export function describeRun(e: { ts: number; tsEnd: number | null; data: unknown }): string {
  const d = (e.data ?? {}) as Record<string, unknown>;
  const minutes = Math.max(1, Math.round(((e.tsEnd ?? e.ts) - e.ts) / 60));
  const temps = typeof d['tempStart'] === 'number' && typeof d['tempStop'] === 'number' ? `, da ${degrees(d['tempStart'])} a ${degrees(d['tempStop'])}` : '';
  return `${minutes} min${temps}: ${radiatorStop(String(d['stop'] ?? ''))}`;
}

function windowsLabel(value: unknown): string {
  const windows = Array.isArray(value) ? (value as HeatingWindow[]) : [];
  return windows.length === 0 ? 'mai' : new Intl.ListFormat('it').format(windows.map((w) => `${clockOf(w.fromMin)}–${clockOf(w.toMin)}${w.ahead ? ' in anticipo' : ''}`));
}

/** One line for a change of the routine's settings (event radiator_settings). */
export function describeRadiatorSettings(data: Record<string, unknown>): string {
  const from = (data['from'] ?? {}) as Record<string, unknown>;
  const to = (data['to'] ?? {}) as Record<string, unknown>;
  const keys = Object.keys(to);
  if (keys.length === 1 && keys[0] === 'enabled') return `Routine del termosifone ${to['enabled'] ? 'attivata' : 'spenta'}`;
  const show = (key: string, value: unknown): string => {
    if (key === 'enabled') return value ? 'attiva' : 'spenta';
    if (key === 'workdays' || key === 'holidays') return windowsLabel(value);
    const f = FIELDS.find((x) => x.key === key);
    return f && typeof value === 'number' ? `${(value / f.scale).toLocaleString('it-IT', { maximumFractionDigits: 1 })} ${f.unit}` : String(value);
  };
  const name = (key: string) => (key === 'enabled' ? 'routine' : (DAYS.find((d) => d.key === key)?.label ?? FIELDS.find((f) => f.key === key)?.label ?? key).toLowerCase());
  return `Routine del termosifone: ${keys.map((k) => `${name(k)} ${show(k, from[k])} → ${show(k, to[k])}`).join(', ')}`;
}
