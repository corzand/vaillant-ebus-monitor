/** Electric radiator (behind a Shelly): type of `GET /api/radiator` and its texts. Pure: the root tests load it directly. */

export interface RadiatorAnswer {
  status: {
    lastReadingTs: number | null;
    lastReading: { powerW: number; on?: boolean } | null;
    failuresInARow: number;
    lastError: string | null;
  };
  summary: { kwh: number; coverage: number; heatingSec: number; maxW: number | null };
  series: { resolution: 'raw' | 'quarter'; ts: number[]; powerW: number[] };
  /** Day by day over more than two days (from local midnights); null on shorter spans. */
  days: { ts: number; kwh: number; coverage: number; heatingSec: number }[] | null;
}

/** Above this it is heating (RADIATOR_ON_W of src/tuya/summary.ts). */
export const RADIATOR_ON_W = 50;

/**
 * What the radiator is doing: off (at the Shelly, or at its own switch: on, its thermostat alone draws
 * about 2 W), or on and either heating or waiting for its thermostat.
 */
export function radiatorState(powerW: number | null, on: boolean | null): { value: string; sub: string; heating: boolean } {
  if (powerW === null) return { value: '—', sub: 'nessuna lettura', heating: false };
  if (powerW >= RADIATOR_ON_W) return { value: `${Math.round(powerW).toLocaleString('it-IT')} W`, sub: 'scalda', heating: true };
  if (on === false) return { value: 'Spento', sub: 'spento dallo Shelly', heating: false };
  if (powerW < 0.5) return { value: 'Spento', sub: 'non assorbe corrente', heating: false };
  return { value: 'Fermo', sub: `in attesa, ${Math.round(powerW)} W`, heating: false };
}
