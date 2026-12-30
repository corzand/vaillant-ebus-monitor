import type { ShellyConfig } from './meter.ts';

/**
 * The switch of a first-generation Shelly, for the radiator routine only (src/control/radiator.ts). Two
 * addresses, fixed here: on always carries a timer that the Shelly runs by itself, so a radiator the app
 * no longer looks after goes off within ON_TIMER_SEC; the controller renews it while it wants heat.
 */

export const ON_TIMER_SEC = 15 * 60;
const ON_PATH = `/relay/0?turn=on&timer=${ON_TIMER_SEC}`;
const OFF_PATH = '/relay/0?turn=off';

async function relay(config: ShellyConfig, path: string): Promise<{ ison?: unknown; has_timer?: unknown; timer_remaining?: unknown }> {
  try {
    const response = await fetch(`http://${config.host}:${config.port}${path}`, { signal: AbortSignal.timeout(config.timeoutMs), redirect: 'error' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return ((await response.json()) ?? {}) as object;
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    throw new Error(`shelly ${config.host}: ${e.name === 'TimeoutError' ? `no answer in ${config.timeoutMs} ms` : (e.cause?.code ?? e.message)}`);
  }
}

/** Switches on, or renews the timer; answers the seconds left on it. A relay on without its timer is switched off again. */
export async function shellyOn(config: ShellyConfig): Promise<number> {
  const state = await relay(config, ON_PATH);
  if (state.ison !== true) throw new Error(`shelly ${config.host}: still off after the command`);
  const left = state.timer_remaining;
  if (state.has_timer !== true || typeof left !== 'number' || left <= 0 || left > ON_TIMER_SEC) {
    await shellyOff(config);
    throw new Error(`shelly ${config.host}: on without its timer, switched off again`);
  }
  return left;
}

export async function shellyOff(config: ShellyConfig): Promise<void> {
  const state = await relay(config, OFF_PATH);
  if (state.ison !== false) throw new Error(`shelly ${config.host}: still on after the command`);
}
