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
  /** The bathroom's temperature from the Hue sensor; null when it is not read. */
  room: { status: RoomStatus; readings: { ts: number; temp: number }[] | null } | null;
}

export interface RoomStatus {
  lastTs: number | null;
  lastTemp: number | null;
  changedTs: number | null;
  battery: number | null;
  failuresInARow: number;
  lastError: string | null;
}

/** At this charge or below, the dashboard asks to change the sensor's batteries (%). */
export const LOW_BATTERY = 15;
/** A reading is stored at least every quarter of an hour: a longer silence is a hole in the chart. */
export const ROOM_GAP_SEC = 20 * 60;

/** The bathroom's temperature now, and what to know about its sensor (null: nothing). */
export function roomState(s: RoomStatus): { value: string; ok: boolean; note: string | null } {
  const ok = s.failuresInARow === 0 && s.lastTemp !== null;
  const note =
    s.failuresInARow > 0
      ? `Il sensore del bagno non dà la temperatura da ${s.failuresInARow} ${s.failuresInARow === 1 ? 'minuto' : 'minuti'}${s.lastError ? ` (${s.lastError})` : ''}.`
      : s.battery !== null && s.battery <= LOW_BATTERY
        ? `La pila del sensore del bagno è al ${s.battery}%: cambiala presto.`
        : null;
  return { value: ok ? `${s.lastTemp!.toLocaleString('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} °C` : '—', ok, note };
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
