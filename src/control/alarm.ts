import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import type { HomeAlarm } from '../pyronix/alarm.ts';
import type { AlarmArea, AreaState, PanelView } from '../pyronix/documents.ts';

/**
 * The alarm's areas, set and unset from the dashboard, the watch and a voice assistant (PYRONIX_AREAS_CONTROL=on), one or several together, and the
 * gate's button, which is an output of the panel (PYRONIX_GATE_OUTPUT). Only when a person asks: nothing here runs
 * by itself, and a command is never sent twice. This is the only code that makes commands for the panel, and only
 * those of `areasPayload` and `gatePayload`.
 */

export interface AreasCommand {
  action: 'set' | 'unset';
  areas: number[];
  /** Set also with something open, which is left out of the alarm until the area is unset. */
  force: boolean;
}

/** A command as the dashboard sends it; null for anything else. */
export function parseAreasCommand(body: unknown): AreasCommand | null {
  if (typeof body !== 'object' || body === null) return null;
  const { action, areas, force = false } = body as Record<string, unknown>;
  if ((action !== 'set' && action !== 'unset') || typeof force !== 'boolean' || (force && action === 'unset')) return null;
  if (!Array.isArray(areas) || areas.length === 0 || new Set(areas).size !== areas.length) return null;
  return areas.every((a) => Number.isInteger(a) && a >= 0 && a <= 255) && areas.length <= 127 ? { action, areas, force } : null;
}

/** As the phone's app writes them: 0x2D sets, 0x2F unsets, then how many areas (0x80 = also with something open) and which. */
export const areasPayload = ({ action, areas, force }: AreasCommand): Buffer =>
  Buffer.from([action === 'set' ? 0x2d : 0x2f, areas.length | (force ? 0x80 : 0), ...[...areas].sort((a, b) => a - b)]);

/** The gate's output as the dashboard sends it, which must be the configured one; null for anything else. */
export function parseGateCommand(body: unknown): number | null {
  const output = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['output'] : null;
  return typeof output === 'number' ? output : null;
}

/** 0x31 switches an output on; a timed one goes off by itself. Tried on a PCX 46 V10.00. */
export const gatePayload = (output: number): Buffer => Buffer.of(0x31, output, 1);

export type AreasOutcome =
  /** The panel says so, area by area; an area just set may still be counting down. */
  | 'done'
  /** Nothing was sent: they already were. */
  | 'already'
  /** Nothing was sent: something is open, and the command was not to leave it out. */
  | 'notReady'
  /** Nothing was sent: the panel says an area cannot be set, or it is in alarm. */
  | 'blocked'
  /** The panel did not set an area: something opened meanwhile, or somebody stopped it. */
  | 'refused'
  /** Sent, without an answer in time: it may have taken effect. */
  | 'unconfirmed';

/** Why a command did not go out at all, whatever the areas say. */
export type AreasRefusal = 'notConnected' | 'busy' | 'unknownArea' | 'notAllowed' | 'levels';

const ARMED: readonly (AreaState | null)[] = ['set', 'setting', 'alarm'];
const armed = (a: AlarmArea): boolean => ARMED.includes(a.state);
/** An area with a window open says `notReady` once unset, not `unset`. An unknown state confirms nothing. */
const disarmed = (a: AlarmArea): boolean => a.state !== null && !armed(a);

/** What the panel made of a command, from what it says after it; null = not yet. */
export function areasOutcome(command: AreasCommand, before: PanelView, after: PanelView): 'done' | 'refused' | null {
  const areas = after.areas.filter((a) => command.areas.includes(a.id));
  if (areas.length === command.areas.length && areas.every(command.action === 'set' ? armed : disarmed)) return 'done';
  if (command.action === 'unset') return null;
  // Only what is new is an answer: an area may still say "cancelled" of the time before, or "not ready" before it is forced.
  const was = new Map(before.areas.map((a) => [a.id, a.state]));
  const no: readonly (AreaState | null)[] = command.force ? ['blocked', 'cancelled'] : ['blocked', 'cancelled', 'notReady'];
  return areas.some((a) => no.includes(a.state) && a.state !== was.get(a.id)) ? 'refused' : null;
}

const CONFIRM_SEC = 20;
/**
 * A second press stops a gate that moves, and must work at once. Only one that follows this soon is not a person's:
 * it is a request sent again. The page holds its button for a second; here less, because the network squeezes two
 * presses together.
 */
const GATE_PAUSE_MS = 500;

/** What may be commanded; the rest of the alarm is only shown. */
export interface AlarmPowers {
  areas: boolean;
  /** The output of the gate's button; null = none. */
  gate: number | null;
}

/** What became of a press of the gate's button. The panel does not say whether anything moved. */
export type GateOutcome = 'sent' | 'notConnected' | 'notAGate' | 'tooSoon';

/** Where the person was, for the log. */
export type CommandSource = 'dashboard' | 'watch' | 'voice';

export class AlarmControl {
  private readonly alarm: HomeAlarm;
  private readonly log: Logger;
  private readonly confirmSec: number;
  readonly powers: AlarmPowers;
  private busy = false;
  private gateMs = -Infinity;
  /** When the gate's button was last pressed from here; null = not since the app started. */
  get gateTs(): UnixSeconds | null {
    return Number.isFinite(this.gateMs) ? Math.floor(this.gateMs / 1000) : null;
  }

  constructor(alarm: HomeAlarm, powers: AlarmPowers, log: Logger, confirmSec = CONFIRM_SEC) {
    this.alarm = alarm;
    this.powers = powers;
    this.log = log;
    this.confirmSec = confirmSec;
  }

  /** Sends a person's command to the panel, which must be connected: that person is looking at it as it is now. */
  async run(command: AreasCommand, from: CommandSource = 'dashboard'): Promise<AreasOutcome | AreasRefusal> {
    if (!this.powers.areas) throw new Error('area commands are off');
    if (this.busy) return 'busy';
    this.busy = true;
    const result = await this.areas(command).finally(() => (this.busy = false));
    this.log(result === 'done' || result === 'already' ? 'info' : 'warn', 'alarm command', { ...command, from, result });
    return result;
  }

  /** Presses the gate's button for a person who is looking at the alarm as it is now. Waits for no other command. */
  pressGate(output: number, from: CommandSource = 'dashboard'): GateOutcome {
    const result = this.gate(output);
    this.log(result === 'sent' ? 'info' : 'warn', 'gate command', { output, from, result });
    return result;
  }

  private gate(output: number): GateOutcome {
    const panel = this.alarm.livePanel();
    if (!panel) return 'notConnected';
    // One that stays on is not a button: this app would leave it on.
    if (output !== this.powers.gate || !panel.outputs.some((o) => o.id === output && o.pulseSec !== null)) return 'notAGate';
    if (Date.now() - this.gateMs < GATE_PAUSE_MS) return 'tooSoon';
    if (!this.alarm.send(gatePayload(output))) return 'notConnected';
    this.gateMs = Date.now();
    return 'sent';
  }

  private async areas(command: AreasCommand): Promise<AreasOutcome | AreasRefusal> {
    const panel = this.alarm.livePanel();
    if (!panel) return 'notConnected';
    // Such a panel is set by levels, with another command.
    if (panel.levels) return 'levels';
    const areas = panel.areas.filter((a) => command.areas.includes(a.id));
    if (areas.length !== command.areas.length) return 'unknownArea';
    const set = command.action === 'set';
    if (!areas.every((a) => (set ? a.canSet : a.canUnset))) return 'notAllowed';
    const left = areas.filter((a) => (set ? a.state !== 'set' && a.state !== 'setting' : !disarmed(a)));
    if (left.length === 0) return 'already';
    if (set && left.some((a) => a.state === 'blocked' || a.state === 'alarm')) return 'blocked';
    if (set && !command.force && left.some((a) => a.state === 'notReady')) return 'notReady';
    const sent = { ...command, areas: left.map((a) => a.id) };
    const result = await this.alarm.command(areasPayload(sent), (after) => areasOutcome(sent, panel, after), this.confirmSec);
    return result === 'notSent' ? 'notConnected' : result;
  }
}
