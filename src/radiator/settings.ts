import type { UnixSeconds } from '../analytics/types.ts';
import type { Db } from '../store/db.ts';
import { insertEvent } from '../store/queries.ts';
import type { HeatingWindow, RadiatorRules } from './logic.ts';

/**
 * The radiator routine's settings, changed from the dashboard and kept in the database: the rules of
 * src/radiator/logic.ts and whether the routine switches the Shelly at all. Every value has limits.
 */

export interface RadiatorSettings extends RadiatorRules {
  /** The routine switches the Shelly. Off until the user turns it on from the dashboard. */
  enabled: boolean;
}

/** Generic hours: each home sets its own from the dashboard. */
export const DEFAULT_SETTINGS: RadiatorSettings = {
  enabled: false,
  target: 21,
  hysteresis: 0.5,
  workdays: [
    { fromMin: 7 * 60, toMin: 8 * 60, ahead: true },
    { fromMin: 19 * 60, toMin: 22 * 60, ahead: false },
  ],
  holidays: [
    { fromMin: 8 * 60, toMin: 10 * 60, ahead: true },
    { fromMin: 18 * 60, toMin: 22 * 60, ahead: false },
  ],
  awaySec: 12 * 3600,
  presentSec: 3 * 3600,
};

type NumberKey = 'target' | 'hysteresis' | 'awaySec' | 'presentSec';
type WindowsKey = 'workdays' | 'holidays';

/** Allowed range of each number: [min, max]. */
export const LIMITS: Record<NumberKey, [number, number]> = {
  target: [16, 24],
  hysteresis: [0.2, 2],
  awaySec: [6 * 3600, 48 * 3600],
  presentSec: [3600, 12 * 3600],
};
export const MAX_WINDOWS = 3;

/** The names the dashboard gives them, for the errors. */
const NAMES: Record<NumberKey, string> = {
  target: 'Temperatura (°C)',
  hysteresis: 'Isteresi (°C)',
  awaySec: 'Casa vuota dopo (s)',
  presentSec: 'Qualcuno in casa entro (s)',
};
const DAYS: Record<WindowsKey, string> = { workdays: 'Giorni lavorativi', holidays: 'Giorni festivi' };

const META_KEY = 'radiator_settings';

export function loadSettings(db: Db): RadiatorSettings {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string } | undefined;
  if (!row) return DEFAULT_SETTINGS;
  const stored = validateSettings(JSON.parse(row.value));
  return 'settings' in stored ? stored.settings : DEFAULT_SETTINGS;
}

function checkWindows(value: unknown, day: string, errors: string[]): HeatingWindow[] {
  if (!Array.isArray(value) || value.length > MAX_WINDOWS) {
    errors.push(`${day}: al massimo ${MAX_WINDOWS} fasce`);
    return [];
  }
  const minute = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
  const windows: HeatingWindow[] = [];
  for (const w of value as Partial<Record<keyof HeatingWindow, unknown>>[]) {
    if (!minute(w?.fromMin, 1439) || !minute(w.toMin, 1440) || w.fromMin >= w.toMin || typeof w.ahead !== 'boolean') {
      errors.push(`${day}: ogni fascia ha un inizio e, più tardi nello stesso giorno, una fine`);
      return [];
    }
    windows.push({ fromMin: w.fromMin, toMin: w.toMin, ahead: w.ahead });
  }
  windows.sort((a, b) => a.fromMin - b.fromMin);
  if (windows.some((w, i) => i > 0 && w.fromMin < windows[i - 1]!.toMin)) errors.push(`${day}: le fasce non si sovrappongono`);
  return windows;
}

/** The settings, checked; what is missing takes its default. */
export function validateSettings(input: unknown): { settings: RadiatorSettings } | { errors: string[] } {
  const raw = (input ?? {}) as Record<string, unknown>;
  const errors: string[] = [];
  const number = (key: NumberKey): number => {
    const [min, max] = LIMITS[key];
    const value = raw[key] ?? DEFAULT_SETTINGS[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max) return value;
    errors.push(`${NAMES[key]}: tra ${min} e ${max}`);
    return min;
  };
  const enabled = raw['enabled'] ?? DEFAULT_SETTINGS.enabled;
  if (typeof enabled !== 'boolean') errors.push('Routine attiva: sì o no');
  const settings: RadiatorSettings = {
    enabled: enabled === true,
    target: number('target'),
    hysteresis: number('hysteresis'),
    workdays: checkWindows(raw['workdays'] ?? DEFAULT_SETTINGS.workdays, DAYS.workdays, errors),
    holidays: checkWindows(raw['holidays'] ?? DEFAULT_SETTINGS.holidays, DAYS.holidays, errors),
    awaySec: number('awaySec'),
    presentSec: number('presentSec'),
  };
  return errors.length > 0 ? { errors } : { settings };
}

/** Saves valid settings and records the change as an event, with what changed. */
export function saveSettings(db: Db, next: RadiatorSettings, now: UnixSeconds): { changed: (keyof RadiatorSettings)[] } {
  const before = loadSettings(db);
  const changed = (Object.keys(next) as (keyof RadiatorSettings)[]).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(before[k]));
  if (changed.length === 0) return { changed };
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(META_KEY, JSON.stringify(next));
  insertEvent(db, 'radiator_settings', now, { from: Object.fromEntries(changed.map((k) => [k, before[k]])), to: Object.fromEntries(changed.map((k) => [k, next[k]])) });
  return { changed };
}
