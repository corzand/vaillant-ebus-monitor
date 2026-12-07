import type { MetricDef } from '../catalog/types.ts';
import type { EbusdFields } from '../ebusd/client.ts';

export type ValueProblem = 'missing_field' | 'out_of_range' | 'unmapped_state' | 'not_numeric';

export interface MappedValue {
  value: number | null;
  problem?: ValueProblem;
  /** Raw value as returned by ebusd, kept for diagnostics (snapshot, logs). */
  raw: unknown;
}

/** Converts the ebusd fields of a message into the numeric value of one metric. */
export function mapValue(fields: EbusdFields, def: MetricDef): MappedValue {
  const fieldName = def.source.field ?? Object.keys(fields)[0];
  if (fieldName === undefined || !(fieldName in fields)) return { value: null, problem: 'missing_field', raw: undefined };
  const raw = fields[fieldName];
  if (raw === null || raw === undefined) return { value: null, raw };

  let value: number;
  if (typeof raw === 'number') {
    value = raw;
  } else if (typeof raw === 'string') {
    const state = def.states?.[raw];
    if (state !== undefined) return { value: state, raw };
    const parsed = Number(raw);
    if (raw.trim() === '' || Number.isNaN(parsed)) return { value: null, problem: def.states ? 'unmapped_state' : 'not_numeric', raw };
    value = parsed;
  } else if (typeof raw === 'boolean') {
    value = raw ? 1 : 0;
  } else {
    return { value: null, problem: 'not_numeric', raw };
  }

  if (def.scale !== undefined) value *= def.scale;
  if (def.decimals !== undefined) value = Number(value.toFixed(def.decimals));
  if (def.range && (value < def.range.min || value > def.range.max)) return { value: null, problem: 'out_of_range', raw };
  return { value, raw };
}
