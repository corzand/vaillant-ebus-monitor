import type { PlugReading } from '../tuya/plug.ts';

/** A first-generation Shelly with a power meter (e.g. Shelly 1PM), read on the LAN. */
export interface ShellyConfig {
  host: string;
  /** 80 on real devices; another port only for tests and `npm run dev`. */
  port: number;
  timeoutMs: number;
}

/**
 * The only address ever asked. On these devices a GET can also write (`/relay/0?turn=on`,
 * `/settings?…`), so the path is fixed here and takes no parameters.
 */
const STATUS_PATH = '/status';

/** One reading of the relay and its meter. Read only. */
export async function readShelly(config: ShellyConfig): Promise<PlugReading> {
  let body: unknown;
  try {
    const response = await fetch(`http://${config.host}:${config.port}${STATUS_PATH}`, { signal: AbortSignal.timeout(config.timeoutMs), redirect: 'error' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    body = await response.json();
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    throw new Error(`shelly ${config.host}: ${e.name === 'TimeoutError' ? `no answer in ${config.timeoutMs} ms` : (e.cause?.code ?? e.message)}`);
  }
  const reading = parseShellyStatus(body);
  if (!reading) throw new Error(`shelly ${config.host}: no power meter in the answer`);
  return reading;
}

/** Power and relay of a `/status` answer; null without a valid meter (a Shelly 1 has none, only the relay). */
export function parseShellyStatus(body: unknown): PlugReading | null {
  const status = body as { relays?: { ison?: unknown; overpower?: unknown }[]; meters?: { power?: unknown; is_valid?: unknown; total?: unknown }[] } | null;
  const meter = status?.meters?.[0];
  const on = status?.relays?.[0]?.ison;
  // A Shelly 1 also lists a meter, always at 0 W and without the energy counter.
  if (typeof meter?.power !== 'number' || meter.is_valid !== true || typeof meter.total !== 'number' || typeof on !== 'boolean') return null;
  return { powerW: meter.power, voltageV: null, currentA: null, on };
}
