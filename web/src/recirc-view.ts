/**
 * The recirculation routine in Acqua calda: its settings as the form shows them (minutes where the
 * app keeps seconds), and the words for its events. Pure, without imports: the root tests load it.
 */

export interface RecircSettings {
  enabled: boolean;
  startBelow: number;
  rises: number;
  minRunSec: number;
  maxSec: number;
  minPauseSec: number;
  probeStaleSec: number;
  fallbackSec: number;
  /** Minutes of the day (local time): motion starts the pump only in between; equal: all day. */
  fromMin: number;
  toMin: number;
}

/** The rules the form shows as numbers (the hours have their own fields). */
export type RuleKey = Exclude<keyof RecircSettings, 'enabled' | 'fromMin' | 'toMin'>;
export type LimitKey = Exclude<keyof RecircSettings, 'enabled'>;

export interface RecircStatus {
  enabled: boolean;
  running: { start: number; reason: string; tempStart: number | null; sec: number } | null;
  pipeTemp: number | null;
  stuck: boolean;
}

/** GET /api/recirc. */
export interface RecircAnswer {
  /** False: the app runs without RECIRC_CONTROL=on, the routine cannot switch the pump. */
  available: boolean;
  settings: RecircSettings;
  defaults: RecircSettings;
  limits: Record<LimitKey, [number, number]>;
  status: RecircStatus | null;
}

export interface SimulatedTotals {
  runs: number;
  minutes: number;
  /** Motions with the pipe already warm: no start. */
  skipped: number;
  /** Motions outside the hours. */
  offHours: number;
  real: { runs: number; minutes: number };
  motions: 'sensor' | 'real runs';
}

/** POST /api/recirc/simulate. */
export interface RecircPreview {
  hours: number;
  current: SimulatedTotals;
  proposed: SimulatedTotals;
}

export interface Field {
  key: RuleKey;
  label: string;
  unit: string;
  /** Seconds (or degrees) per unit shown. */
  scale: number;
  step: number;
  hint: string;
}

/** The form's fields, in their order. */
export const FIELDS: readonly Field[] = [
  { key: 'startBelow', label: 'Parte solo con il tubo sotto', unit: '°C', scale: 1, step: 0.5, hint: 'La sonda legge circa 10 °C meno dell’acqua.' },
  { key: 'rises', label: 'Si spegne dopo letture in salita di fila', unit: '', scale: 1, step: 1, hint: 'Il tubo che sale vuol dire che l’acqua calda è arrivata.' },
  { key: 'minRunSec', label: 'Salite ignorate nei primi', unit: 's', scale: 1, step: 10, hint: 'All’avvio il tubo può ancora assestarsi.' },
  { key: 'maxSec', label: 'Durata massima', unit: 'min', scale: 60, step: 0.5, hint: 'Si spegne comunque dopo questo tempo.' },
  { key: 'minPauseSec', label: 'Pausa minima tra due accensioni', unit: 'min', scale: 60, step: 1, hint: 'Dopo uno spegnimento, il movimento non la riaccende prima.' },
  { key: 'probeStaleSec', label: 'Sonda considerata muta dopo', unit: 'min', scale: 60, step: 5, hint: 'La sonda manda una lettura almeno ogni ora.' },
  { key: 'fallbackSec', label: 'Senza sonda resta accesa', unit: 'min', scale: 60, step: 0.5, hint: 'Come la vecchia routine, finché la sonda non torna.' },
];

/** The settings in the form's units. */
export function toForm(s: RecircSettings): Record<RuleKey, number> {
  return Object.fromEntries(FIELDS.map((f) => [f.key, s[f.key] / f.scale])) as Record<RuleKey, number>;
}

/** The form back in the app's units: whole seconds; null where a field is empty or not a number. */
export function fromForm(form: Record<RuleKey, number | null | undefined>): Record<RuleKey, number | null> {
  return Object.fromEntries(
    FIELDS.map((f) => {
      const v = form[f.key];
      if (v === null || v === undefined || !Number.isFinite(v)) return [f.key, null];
      return [f.key, f.scale === 1 ? v : Math.round(v * f.scale)];
    }),
  ) as Record<RuleKey, number | null>;
}

/** A limit in the form's units. */
export const limitOf = (f: Field, limits: Record<LimitKey, [number, number]>): [number, number] => [limits[f.key][0] / f.scale, limits[f.key][1] / f.scale];

/** The keys whose value differs, in the order of `a`. */
export function changedKeys<K extends string>(a: Record<K, number | null>, b: Record<K, number | null>): K[] {
  return (Object.keys(a) as K[]).filter((k) => a[k] !== b[k]);
}

/** The hours as the form shows them. */
export interface HoursForm {
  from: string;
  to: string;
  allDay: boolean;
}

/** A minute of the day as HH:MM. */
export const clockOf = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** HH:MM as a minute of the day; null if it is not a time. */
export function minuteOf(time: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

export function toHours(s: Pick<RecircSettings, 'fromMin' | 'toMin'>, defaults: Pick<RecircSettings, 'fromMin' | 'toMin'>): HoursForm {
  // All day keeps the default hours in the fields, ready if it is unticked.
  const shown = s.fromMin === s.toMin ? defaults : s;
  return { from: clockOf(shown.fromMin), to: clockOf(shown.toMin), allDay: s.fromMin === s.toMin };
}

/** The hours in the app's units; null where a time is missing, and both null for the same time twice. */
export function fromHours(h: HoursForm): { fromMin: number | null; toMin: number | null } {
  if (h.allDay) return { fromMin: 0, toMin: 0 };
  const fromMin = minuteOf(h.from);
  const toMin = minuteOf(h.to);
  return fromMin !== null && fromMin === toMin ? { fromMin: null, toMin: null } : { fromMin, toMin };
}

/** The hours in words. */
export const hoursLabel = (fromMin: number, toMin: number) => (fromMin === toMin ? 'a tutte le ore' : `dalle ${clockOf(fromMin)} alle ${clockOf(toMin)}`);

/** Who started a run (event recirc_auto, data.start): someone from the watch, or motion. */
export const startLabel = (start: string) => (start === 'watch' ? 'chiesto dall’orologio' : 'dalla routine');

/** Why a run of the routine ended (event recirc_auto, data.stop). */
export function stopLabel(stop: string): string {
  switch (stop) {
    case 'rising':
      return 'il tubo sale';
    case 'max':
      return 'tempo massimo';
    case 'altrove':
      return 'spenta a mano';
    case 'watch':
      return 'fermata dall’orologio';
    case 'disattivata':
      return 'routine spenta';
    case 'app':
      return 'riavvio dell’app';
    default:
      return stop;
  }
}

/** A value of the routine with its unit, as the events show it. */
export function settingValue(key: string, value: unknown): string {
  if (key === 'enabled') return value ? 'attiva' : 'spenta';
  if ((key === 'fromMin' || key === 'toMin') && typeof value === 'number') return clockOf(value);
  const f = FIELDS.find((x) => x.key === key);
  if (!f || typeof value !== 'number') return String(value);
  const shown = (value / f.scale).toLocaleString('it-IT', { maximumFractionDigits: 1 });
  return f.unit ? `${shown} ${f.unit}` : shown;
}

/** One line for a change of the routine's settings (event recirc_settings). */
export function describeSettings(data: Record<string, unknown>): string {
  const from = (data['from'] ?? {}) as Record<string, unknown>;
  const to = (data['to'] ?? {}) as Record<string, unknown>;
  const keys = Object.keys(to);
  if (keys.length === 1 && keys[0] === 'enabled') return `Routine del ricircolo ${to['enabled'] ? 'attivata' : 'spenta'}`;
  const hours = (s: Record<string, unknown>) => (typeof s['fromMin'] === 'number' && typeof s['toMin'] === 'number' ? hoursLabel(s['fromMin'], s['toMin']) : '?');
  const parts = keys.filter((k) => k !== 'toMin').map((k) => {
    if (k === 'fromMin') return `orario ${hours(from)} → ${hours(to)}`;
    const name = k === 'enabled' ? 'routine' : (FIELDS.find((f) => f.key === k)?.label.toLowerCase() ?? k);
    return `${name} ${settingValue(k, from[k])} → ${settingValue(k, to[k])}`;
  });
  return `Routine del ricircolo: ${parts.join(', ')}`;
}
