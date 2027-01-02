import type { Logger } from '../log.ts';
import type { Notifier } from '../notify/notifier.ts';
import type { HomeAlarm } from '../pyronix/alarm.ts';
import type { AreaState } from '../pyronix/documents.ts';
import type { AlarmControl } from './alarm.ts';

/**
 * What a voice assistant may ask of the alarm panel (voice/, VOICE_TOKEN): the gate's button (VOICE_GATE=on), and
 * one area, always the same, set and unset (VOICE_AREA). Approved by the user on 2 January 2027. The commands are
 * those of src/control/alarm.ts, sent once; here is only what a voice adds: nobody is looking at a screen, so
 * the connection is made on demand, a command that could not leave in time never leaves, and the answer is what
 * became of it in the end.
 */

export const VOICE_COMMANDS = ['gate', 'set', 'unset'] as const;
export type VoiceCommand = (typeof VOICE_COMMANDS)[number];
export const isVoiceCommand = (v: unknown): v is VoiceCommand => VOICE_COMMANDS.includes(v as VoiceCommand);

export type VoiceResult =
  | 'done'
  /** Said twice: the first is being carried out, and has its own answer. */
  | 'repeated'
  /** Something is open: nothing was sent. */
  | 'open'
  /** The panel could not be reached: nothing was sent, and nothing will be. */
  | 'unreachable'
  | 'failed';

/** What is offered; the area is the panel's own number. */
export interface VoicePowers {
  gate: boolean;
  area: number | null;
}

interface VoiceTimes {
  /**
   * After this without a connection the command is dropped. Measured: 11 to 36 seconds, and one try in four fails.
   * An area waits for a second try; a gate must not move long after it was asked to.
   */
  connectMs: { gate: number; area: number };
  /** An area counts down before it is set. */
  exitMs: number;
  /**
   * "Open the gate" said again while it moves would stop it, as a second press does: for this long after a press,
   * from anywhere, it is taken as said twice. To stop the gate there are the buttons.
   */
  gateMs: number;
  pollMs: number;
}
const TIMES: VoiceTimes = { connectMs: { gate: 45_000, area: 100_000 }, exitMs: 150_000, gateMs: 25_000, pollMs: 250 };

const SAID: Record<VoiceCommand, string> = { gate: 'apri il cancello', set: "inserisci l'allarme", unset: "disinserisci l'allarme" };
const IN_FORCE: readonly (AreaState | null)[] = ['set', 'alarm'];

export interface VoiceDeps {
  alarm: HomeAlarm;
  control: AlarmControl;
  powers: VoicePowers;
  /** A failure is also written: a voice that says "ok" at once must not leave the home believing that it is set. */
  notifier: Notifier;
  log: Logger;
  times?: Partial<VoiceTimes>;
}

export class VoiceControl {
  private readonly d: VoiceDeps;
  private readonly times: VoiceTimes;
  private readonly underWay = new Set<VoiceCommand>();
  /** Which of "set" and "unset" was said last: the one before, if it has not left yet, is dropped. */
  private lastArea = 0;

  constructor(deps: VoiceDeps) {
    this.d = deps;
    this.times = { ...TIMES, ...deps.times };
  }

  get powers(): VoicePowers {
    return this.d.powers;
  }

  may(command: VoiceCommand): boolean {
    return command === 'gate' ? this.powers.gate : this.powers.area !== null;
  }

  /** Carries out what was said, and answers when it is known how it ended: up to some minutes later. */
  async run(command: VoiceCommand): Promise<VoiceResult> {
    if (!this.may(command)) throw new Error(`voice command ${command} is off`);
    if (this.underWay.has(command) || (command === 'gate' && this.gateJustPressed())) {
      this.d.log('info', 'voice command repeated', { command });
      return 'repeated';
    }
    this.underWay.add(command);
    const result = await (command === 'gate' ? this.gate() : this.area(command)).finally(() => this.underWay.delete(command));
    this.d.log(result === 'done' || result === 'repeated' ? 'info' : 'warn', 'voice command', { command, result });
    if (result !== 'done' && result !== 'repeated') await this.tell(command, result);
    return result;
  }

  private gateJustPressed(): boolean {
    const { gateTs } = this.d.control;
    return gateTs !== null && Date.now() - gateTs * 1000 < this.times.gateMs;
  }

  private async gate(): Promise<VoiceResult> {
    if (!(await this.connected(this.times.connectMs.gate))) return 'unreachable';
    // Somebody may have pressed a button in the meantime.
    if (this.gateJustPressed()) return 'repeated';
    return this.d.control.pressGate(this.d.control.powers.gate!, 'voice') === 'sent' ? 'done' : 'unreachable';
  }

  private async area(action: 'set' | 'unset'): Promise<VoiceResult> {
    const mine = ++this.lastArea;
    const area = this.powers.area!;
    const connected = await this.connected(this.times.connectMs.area);
    if (mine !== this.lastArea) return 'repeated';
    if (!connected) return 'unreachable';
    // Never with something left out: nobody has seen what.
    const outcome = await this.d.control.run({ action, areas: [area], force: false }, 'voice');
    if (outcome === 'notReady') return 'open';
    if (outcome === 'notConnected') return 'unreachable';
    if (outcome !== 'done' && outcome !== 'already') return 'failed';
    return action === 'unset' || (await this.inForce(area)) ? 'done' : 'failed';
  }

  /** The panel has taken the command and counts down: set is what it says at the end. */
  private async inForce(area: number): Promise<boolean> {
    let state: AreaState | null = null;
    await this.until(() => {
      this.d.alarm.look();
      const panel = this.d.alarm.livePanel();
      state = panel?.areas.find((a) => a.id === area)?.state ?? null;
      return state !== 'setting';
    }, this.times.exitMs);
    return IN_FORCE.includes(state);
  }

  private async connected(waitMs: number): Promise<boolean> {
    const { alarm } = this.d;
    if (alarm.connect().connection === 'off') return false;
    await this.until(() => alarm.look().connection !== 'connecting', waitMs);
    return alarm.livePanel() !== null;
  }

  private async until(check: () => boolean, forMs: number): Promise<void> {
    const end = Date.now() + forMs;
    while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, this.times.pollMs));
  }

  /** Says what was asked and not which window is open: an email goes through others' hands. */
  private async tell(command: VoiceCommand, result: 'open' | 'unreachable' | 'failed'): Promise<void> {
    const why = { open: "C'è qualcosa di aperto, quindi non è partito niente.", unreachable: 'La centrale non era raggiungibile, quindi non è partito niente.', failed: 'La centrale non ha confermato: il comando potrebbe anche essere arrivato.' }[result];
    await this.d.notifier
      .send('Comando a voce non riuscito', `«${SAID[command]}» non è andato a buon fine. ${why}\n\nGuarda lo stato nella dashboard, in Casa.`)
      .catch((err: Error) => this.d.log('warn', 'voice command: email not sent', { error: err.message }));
  }
}
