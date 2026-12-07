import type { ProcessRow } from './anomalies.ts';
import type { UnixSeconds } from './types.ts';

/** Columns of the `process` table used by the analyses (cycles, anomalies, report). */
export const ANALYSIS_COLUMNS = [
  'flowTemp',
  'returnTemp',
  'flowSetpoint',
  'outdoorTemp',
  'compressorModulation',
  'electricPower',
  'thermalPower',
  'heaterOn',
  'errorCode',
] as const;

export type AnalysisColumn = (typeof ANALYSIS_COLUMNS)[number];

/**
 * "Compressor producing heat". Assumption until the real states are known from the inventory:
 * modulation above zero, or, without modulation, electric power above 0.1 kW. The temperature
 * self-test (compressor stopped, pump sampling) has zero modulation, so it is not a cycle.
 */
export function compressorOn(values: Partial<Record<AnalysisColumn, number | null>>): boolean | null {
  const modulation = values.compressorModulation;
  if (modulation !== null && modulation !== undefined) return modulation > 0;
  const power = values.electricPower;
  if (power !== null && power !== undefined) return power > 0.1;
  return null;
}

export function toProcessRow(ts: UnixSeconds, v: Partial<Record<AnalysisColumn, number | null>>): ProcessRow {
  const n = (k: AnalysisColumn) => v[k] ?? null;
  const heater = n('heaterOn');
  return {
    ts,
    compressorOn: compressorOn(v),
    flowTemp: n('flowTemp'),
    returnTemp: n('returnTemp'),
    flowSetpoint: n('flowSetpoint'),
    outdoorTemp: n('outdoorTemp'),
    heaterOn: heater === null ? null : heater > 0,
    errorCode: n('errorCode'),
  };
}
