/**
 * The Eventi section's filters and the context each event opens. Pure, without imports: the root
 * tests load it directly.
 */

export type EventFilter = 'all' | 'notes' | 'settings' | 'anomalies' | 'system';

/** The filters in their order, with the kinds of event each shows ('all': every kind below). */
export const FILTERS: readonly { id: EventFilter; label: string; kinds: readonly string[] }[] = [
  { id: 'all', label: 'Tutti', kinds: [] },
  { id: 'notes', label: 'Note', kinds: ['note'] },
  // The tests that wrote settings (restart, room modulation) are settings too, and so are the
  // recirculation and radiator routines'. Their runs are not events here (several a day).
  { id: 'settings', label: 'Impostazioni', kinds: ['setting_change', 'setting_baseline', 'restart_test', 'restart_test_done', 'modulation_test', 'recirc_settings', 'radiator_settings'] },
  { id: 'anomalies', label: 'Anomalie', kinds: ['anomaly', 'low_regime', 'recirc_long', 'dhw_outlet'] },
  { id: 'system', label: 'Sistema', kinds: ['bus_down', 'samples_dropped', 'deploy', 'clock_set'] },
];

/** Every kind the section lists (cycles are not events for a person: they have their own list). */
export const EVENT_KINDS: readonly string[] = FILTERS.flatMap((f) => f.kinds);

export function inFilter(kind: string, filter: EventFilter): boolean {
  return filter === 'all' ? EVENT_KINDS.includes(kind) : (FILTERS.find((f) => f.id === filter)?.kinds.includes(kind) ?? false);
}

/** How many events each filter would show. */
export function filterCounts(kinds: readonly string[]): Record<EventFilter, number> {
  return Object.fromEntries(FILTERS.map((f) => [f.id, kinds.filter((k) => inFilter(k, f.id)).length])) as Record<EventFilter, number>;
}

export interface EventContext {
  /** The section that shows it. */
  hash: string;
  /** The period to open it on. */
  from: number;
  to: number;
}

const HOUR = 3600;
const DAY = 24 * HOUR;

/**
 * Where an event is looked at: a setting change on Riscaldamento over the 2 days before and after; an
 * anomaly, a low regime, a bus outage or a test centred on it in its section; a note on the 6 hours
 * around it. The period never ends past `now`. Null: nothing to show (updates, the controller clock).
 */
export function contextOf(e: { kind: string; ts: number; tsEnd: number | null }, now: number): EventContext | null {
  const around = (hash: string, before: number, after: number): EventContext => ({ hash, from: e.ts - before, to: Math.min(now, (e.tsEnd ?? e.ts) + after) });
  const centred = (hash: string): EventContext => {
    const margin = Math.max(HOUR, Math.round(((e.tsEnd ?? e.ts) - e.ts) / 2));
    return around(hash, margin, margin);
  };
  switch (e.kind) {
    case 'setting_change':
    case 'setting_baseline':
    case 'radiator_settings':
      return around('#/riscaldamento', 2 * DAY, 2 * DAY);
    case 'anomaly':
    case 'low_regime':
    case 'bus_down':
    case 'restart_test':
    case 'restart_test_done':
    case 'modulation_test':
      return centred('#/riscaldamento');
    case 'recirc_long':
    case 'dhw_outlet':
      return centred('#/acqua-calda');
    case 'recirc_settings':
      return around('#/acqua-calda', DAY, DAY);
    case 'note':
      return around('#/riscaldamento', 6 * HOUR, 6 * HOUR);
    default:
      return null;
  }
}
