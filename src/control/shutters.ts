import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import type { Db } from '../store/db.ts';
import { tahomaCall, type TahomaConfig } from '../tahoma/client.ts';
import { MOVES, readShutters, type Move, type Shutter } from '../tahoma/shutters.ts';

/**
 * The RTS shutters, moved from the dashboard (TAHOMA_SHUTTERS_CONTROL=on): open, stop, close and "my", one
 * shutter at a time. Only when a person asks: nothing here runs by itself. This is the only code that sends
 * the TaHoma anything but a GET, and only the body of `actionFor`.
 *
 * "stop" and "my" are the same button of an RTS remote: a shutter that is already still may take either as
 * "go to your favourite position".
 */

export interface ShutterCommand {
  shutter: string;
  move: Move;
}

/** A command as the dashboard sends it; null for anything else. */
export function parseShutterCommand(body: unknown): ShutterCommand | null {
  if (typeof body !== 'object' || body === null) return null;
  const { shutter, move } = body as Record<string, unknown>;
  return typeof shutter === 'string' && (MOVES as readonly unknown[]).includes(move) ? { shutter, move: move as Move } : null;
}

/**
 * The parameter is how long the box keeps the radio for the command, in seconds: 15 to 30 unless told, and a
 * "stop" pressed meanwhile would wait for it.
 */
export const actionFor = (shutter: Shutter, move: Move): object => ({ label: 'Dashboard', actions: [{ deviceURL: shutter.url, commands: [{ name: move, parameters: [0] }] }] });

/** The last command the app sent: all it knows of a shutter, which the remote can also move. */
export interface LastMove {
  move: Move;
  ts: UnixSeconds;
}

export interface ShutterView {
  id: string;
  name: string;
  last: LastMove | null;
}

const META_KEY = 'shutters';
/** The box's list is good for a command this long: a "stop" goes out at once, not after a reading. */
const LIST_SEC = 15 * 60;

export class HomeShutters {
  /** Commands allowed (TAHOMA_SHUTTERS_CONTROL=on); otherwise the shutters are only listed. */
  readonly control: boolean;
  private readonly db: Db;
  private readonly config: TahomaConfig;
  private readonly log: Logger;
  private known: { shutters: Shutter[]; ts: UnixSeconds } | null = null;
  /** The command under way: the next one waits for it, so that a "stop" never overtakes its "close". */
  private last: Promise<unknown> = Promise.resolve();

  constructor(db: Db, config: TahomaConfig, control: boolean, log: Logger) {
    this.db = db;
    this.config = config;
    this.control = control;
    this.log = log;
  }

  async list(now: UnixSeconds): Promise<ShutterView[]> {
    const shutters = await this.read(now);
    const last = this.lastMoves();
    return shutters.map(({ id, name }) => ({ id, name, last: last[id] ?? null }));
  }

  /** Sends a person's command; null when the box has no such shutter. Rejects when it does not take it. */
  run(command: ShutterCommand, now: UnixSeconds): Promise<LastMove | null> {
    const mine = this.last.then(() => this.move(command, now));
    this.last = mine.catch(() => {});
    return mine;
  }

  private async move({ shutter: id, move }: ShutterCommand, now: UnixSeconds): Promise<LastMove | null> {
    if (!this.control) throw new Error('shutter commands are off');
    const byId = (s: Shutter): boolean => s.id === id;
    const fresh = this.known !== null && now - this.known.ts < LIST_SEC;
    const shutter = (fresh ? this.known?.shutters.find(byId) : undefined) ?? (await this.read(now)).find(byId);
    if (!shutter) return null;
    await tahomaCall(this.config, 'POST', '/exec/apply', actionFor(shutter, move));
    this.log('info', 'shutter command', { shutter: id, move });
    const last = { move, ts: now };
    this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(META_KEY, JSON.stringify({ ...this.lastMoves(), [id]: last }));
    return last;
  }

  private async read(now: UnixSeconds): Promise<Shutter[]> {
    const shutters = await readShutters(this.config);
    this.known = { shutters, ts: now };
    return shutters;
  }

  private lastMoves(): Record<string, LastMove> {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as Record<string, LastMove>) : {};
  }
}
