/**
 * How often a metric is read and where it is stored:
 * - process:   every 60 s, one column in the `process` table
 * - parameter: every 60 s, stored only as `setting_*` events when the value changes
 * - counter:   every 15 min, one column in the `counters` table
 */
export type MetricGroup = 'process' | 'parameter' | 'counter';

export const METRIC_GROUPS: readonly MetricGroup[] = ['process', 'parameter', 'counter'];

export interface EbusdSource {
  /** ebusd circuit name, e.g. `hmu` (heat pump) or `700` (multiMATIC VRC 700). */
  circuit: string;
  /** ebusd message name. */
  message: string;
  /** Field inside the message; when omitted the first field is used. */
  field?: string;
}

export interface MetricDef {
  group: MetricGroup;
  /** Italian label for the dashboard and reports. */
  label: string;
  unit: string;
  source: EbusdSource;
  /** Plausible range: values outside it are discarded and counted as invalid. */
  range?: { min: number; max: number };
  /** Numeric codes for textual values (states, modes). Unknown texts are discarded and reported. */
  states?: Readonly<Record<string, number>>;
  /** Factor applied to the raw value, e.g. 0.001 for W → kW. */
  scale?: number;
  /** Decimals kept after `scale` (ebusd rounds its JSON values, so a scaled value can be slightly off). */
  decimals?: number;
  /** `false` until the message has been confirmed on the real bus (inventory, plan step B1). */
  verified: boolean;
}

export type Catalog = Readonly<Record<string, MetricDef>>;

/** Metric keys become SQL column names: keep them to safe identifiers. */
export const METRIC_KEY_PATTERN = /^[a-z][a-zA-Z0-9]*$/;

export function validateCatalog(catalog: Catalog): void {
  for (const [key, def] of Object.entries(catalog)) {
    if (!METRIC_KEY_PATTERN.test(key)) throw new Error(`Invalid metric key "${key}": must match ${METRIC_KEY_PATTERN}`);
    if (def.range && def.range.min > def.range.max) throw new Error(`Metric "${key}": range min > max`);
  }
}

export function metricsOf(catalog: Catalog, group: MetricGroup): [string, MetricDef][] {
  return Object.entries(catalog).filter(([, def]) => def.group === group);
}
