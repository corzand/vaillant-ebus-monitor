import type { UnixSeconds } from '../analytics/types.ts';
import type { Db } from '../store/db.ts';
import { insertEvent } from '../store/queries.ts';
import { DEFAULT_RULES, type RecircRules } from './logic.ts';

/**
 * The recirculation routine's settings, changed from the dashboard and kept in the database: the
 * rules of src/recirc/logic.ts and whether the routine switches the pump at all. Every value has
 * limits, so that no setting can leave the pump running or the hot water never arriving.
 */

export interface RecircSettings extends RecircRules {
  /** The routine switches the pump. Off until the user turns it on from the dashboard. */
  enabled: boolean;
}

export const DEFAULT_SETTINGS: RecircSettings = { ...DEFAULT_RULES, enabled: false };

/** Allowed range of each number: [min, max]. */
export const LIMITS: Record<keyof RecircRules, [number, number]> = {
  startBelow: [20, 40],
  rises: [1, 4],
  minRunSec: [0, 180],
  maxSec: [120, 480],
  minPauseSec: [0, 3600],
  probeStaleSec: [1800, 3 * 3600],
  fallbackSec: [60, 480],
  fromMin: [0, 1439],
  toMin: [0, 1439],
};

/** Whole numbers only. */
const WHOLE: readonly (keyof RecircRules)[] = ['rises', 'fromMin', 'toMin'];
/** Saved together: one of them alone does not say what the hours are. */
const HOURS: readonly (keyof RecircSettings)[] = ['fromMin', 'toMin'];

/** The names the dashboard gives them, for the errors. */
const NAMES: Record<keyof RecircRules, string> = {
  startBelow: 'Parte sotto (°C)',
  rises: 'Letture in salita',
  minRunSec: 'Salite ignorate nei primi (s)',
  maxSec: 'Durata massima (s)',
  minPauseSec: 'Pausa minima (s)',
  probeStaleSec: 'Sonda muta dopo (s)',
  fallbackSec: 'Senza sonda accesa per (s)',
  fromMin: 'Dalle (minuto del giorno)',
  toMin: 'Alle (minuto del giorno)',
};

const META_KEY = 'recirc_settings';

export function loadSettings(db: Db): RecircSettings {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string } | undefined;
  if (!row) return DEFAULT_SETTINGS;
  const stored = validateSettings({ ...DEFAULT_SETTINGS, ...(JSON.parse(row.value) as object) });
  return 'settings' in stored ? stored.settings : DEFAULT_SETTINGS;
}

/** The settings, checked: every number within its limits (rises a whole number), enabled a boolean. */
export function validateSettings(input: unknown): { settings: RecircSettings } | { errors: string[] } {
  const raw = (input ?? {}) as Record<string, unknown>;
  const errors: string[] = [];
  const out: Record<string, unknown> = {};
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const value = raw[key] ?? DEFAULT_SETTINGS[key as keyof RecircRules];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) errors.push(`${NAMES[key as keyof RecircRules]}: tra ${min} e ${max}`);
    else if (WHOLE.includes(key as keyof RecircRules) && !Number.isInteger(value)) errors.push(`${NAMES[key as keyof RecircRules]}: un numero intero`);
    else out[key] = value;
  }
  const enabled = raw['enabled'] ?? DEFAULT_SETTINGS.enabled;
  if (typeof enabled !== 'boolean') errors.push('Routine attiva: sì o no');
  else out['enabled'] = enabled;
  return errors.length > 0 ? { errors } : { settings: out as unknown as RecircSettings };
}

/** Saves valid settings and records the change as an event, with what changed. */
export function saveSettings(db: Db, next: RecircSettings, now: UnixSeconds): { changed: (keyof RecircSettings)[] } {
  const before = loadSettings(db);
  const changed = (Object.keys(next) as (keyof RecircSettings)[]).filter((k) => next[k] !== before[k]);
  if (changed.length === 0) return { changed };
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(META_KEY, JSON.stringify(next));
  const recorded = changed.some((k) => HOURS.includes(k)) ? [...changed.filter((k) => !HOURS.includes(k)), ...HOURS] : changed;
  insertEvent(db, 'recirc_settings', now, { from: Object.fromEntries(recorded.map((k) => [k, before[k]])), to: Object.fromEntries(recorded.map((k) => [k, next[k]])) });
  return { changed };
}

export function rulesOf(s: RecircSettings): RecircRules {
  const { enabled: _enabled, ...rules } = s;
  return rules;
}
