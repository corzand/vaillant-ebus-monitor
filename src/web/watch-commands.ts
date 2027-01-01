import type { UnixSeconds } from '../analytics/types.ts';
import type { AwaySwitch } from '../control/away.ts';
import type { RadiatorController, RadiatorRequest } from '../control/radiator.ts';
import type { RecircController, RequestResult } from '../control/recirc.ts';
import type { Logger } from '../log.ts';

/**
 * What the watch may ask for (`POST /api/watch`), and nothing else: each command was approved by the user.
 * The controllers decide, within their own limits.
 */
export const WATCH_COMMANDS = ['hot_water', 'hot_water_stop', 'radiator', 'radiator_stop', 'going_out', 'back_home'] as const;
export type WatchCommand = (typeof WATCH_COMMANDS)[number];

/** `late`: no answer yet when the watch had to have one; the command goes on. */
export type CommandResult = RequestResult | RadiatorRequest | 'stopped' | 'not_running' | 'done' | 'late';

export interface WatchControls {
  recirc?: RecircController | undefined;
  radiator?: RadiatorController | undefined;
  away?: AwaySwitch | undefined;
}

/** How long "heat now" lasts from the watch, as the dashboard's button. */
export const HEAT_MIN = 30;

export const isWatchCommand = (value: unknown): value is WatchCommand => (WATCH_COMMANDS as readonly unknown[]).includes(value);

/** Gives the command; null when what it switches is not configured. */
export function runWatchCommand(command: WatchCommand, { recirc, radiator, away }: WatchControls, now: UnixSeconds, log: Logger): Promise<CommandResult> | null {
  switch (command) {
    case 'hot_water':
      return recirc?.request(now) ?? null;
    case 'hot_water_stop':
      return recirc?.halt(now) ?? null;
    case 'radiator':
      return radiator?.request(HEAT_MIN, now) ?? null;
    case 'radiator_stop':
      return radiator?.halt(now) ?? null;
    case 'going_out':
    case 'back_home':
      return away ? presence(away, radiator, command === 'going_out', now, log) : null;
  }
}

async function presence(away: AwaySwitch, radiator: RadiatorController | undefined, out: boolean, now: UnixSeconds, log: Logger): Promise<'done' | 'failed'> {
  try {
    await away.set(out, now);
  } catch (err) {
    log('warn', 'away switch not set from the watch', { out, error: (err as Error).message });
    return 'failed';
  }
  log('info', 'away switch set from the watch', { out });
  // The radiator follows at once, not at its next look.
  await radiator?.tick(now);
  return 'done';
}

/** `promise`, or `late` when it takes longer than `ms`: the watch waits only so long (the work goes on). */
export async function orLate<T>(promise: Promise<T>, ms: number): Promise<T | 'late'> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}
