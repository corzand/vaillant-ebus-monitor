import { PanelRecords, type PanelView } from './documents.ts';
import { cloudFailure, cloudMessage, cloudReply, FrameBuffer, FrameCodec, Handshake, PyronixError, type PyronixConfig } from './protocol.ts';

/**
 * One session with the panel through PyronixCloud, over Node's own WebSocket. The panel takes one at a time:
 * while this is open the phone's app stays out, so whoever opens it must close it soon (src/pyronix/alarm.ts).
 */

/** From the first message to everything said once. */
const LOGIN_MS = 45_000;
/** The cloud sends a sign of life every 51 s or so. */
const SILENCE_MS = 130_000;
/** After this long without one a command does not go out: on a connection that is gone it could still arrive, much later. */
const DEAF_MS = 75_000;
/** The heartbeat: with the login and the goodbye, all that this sends to a panel by itself. */
const HEARTBEAT = Buffer.from(' ');

export interface LinkEvents {
  /** Everything the panel has said, after the login and after each change. */
  update(view: PanelView): void;
  /** Once, when the session is over; null when it was closed from here. */
  end(error: PyronixError | null): void;
}

export class PanelLink {
  private readonly config: PyronixConfig;
  private readonly events: LinkEvents;
  private readonly socket: WebSocket;
  private readonly buffer = new FrameBuffer();
  private readonly codec = new FrameCodec();
  private readonly handshake: Handshake;
  private readonly records = new PanelRecords();
  private stage: 'cloud' | 'handshake' | 'panel' | 'over' = 'cloud';
  private asked = new Set<string>();
  private timer: NodeJS.Timeout;
  private heardMs = 0;

  constructor(config: PyronixConfig, events: LinkEvents) {
    this.config = config;
    this.events = events;
    this.handshake = new Handshake(config, this.codec);
    this.timer = setTimeout(() => this.finish(new PyronixError('offline', 'no answer in time')), LOGIN_MS);
    this.socket = new WebSocket(config.url);
    this.socket.binaryType = 'arraybuffer';
    this.socket.onopen = () => this.socket.send(cloudMessage(config, 'subscription'));
    this.socket.onmessage = ({ data }) => this.receive(typeof data === 'string' ? data : Buffer.from(data as ArrayBuffer).toString('latin1'));
    this.socket.onerror = () => this.finish(new PyronixError('offline', 'no connection to the cloud'));
    this.socket.onclose = () => this.finish(new PyronixError('offline', 'the connection dropped'));
  }

  /** Sends the panel a command, once; false = not connected, and nothing was sent. */
  send(command: Buffer): boolean {
    if (this.stage !== 'panel' || !this.records.complete || this.socket.readyState !== WebSocket.OPEN) return false;
    if (Date.now() - this.heardMs > DEAF_MS) {
      this.finish(new PyronixError('offline', 'the cloud went silent'));
      return false;
    }
    this.socket.send(this.codec.frame('D', command));
    return true;
  }

  /** Says goodbye to the panel, which is then free for the phone's app. */
  close(): void {
    this.finish(null);
  }

  private finish(error: PyronixError | null): void {
    if (this.stage === 'over') return;
    const { stage } = this;
    this.stage = 'over';
    clearTimeout(this.timer);
    if (stage !== 'cloud' && this.socket.readyState === WebSocket.OPEN) this.socket.send(this.codec.frame(this.codec.key ? 'E' : 'F'));
    this.socket.close();
    this.events.end(error);
  }

  /** `events.update` may have closed the link meanwhile. */
  private over(): boolean {
    return this.stage === 'over';
  }

  private receive(text: string): void {
    if (this.over()) return;
    this.heardMs = Date.now();
    try {
      if (/^\s$/.test(text)) {
        if (this.stage === 'panel') this.socket.send(this.codec.frame('D', HEARTBEAT));
      } else {
        for (const message of this.buffer.feed(text)) this.handle(message);
      }
      if (this.records.complete && !this.over()) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.finish(new PyronixError('offline', 'the cloud went silent')), SILENCE_MS);
      }
    } catch (err) {
      this.finish(err instanceof PyronixError ? err : new PyronixError('protocol', 'an answer that could not be read'));
    }
  }

  private handle(message: string): void {
    const reply = cloudReply(message);
    if (reply !== null) return this.handleCloud(reply);
    if (this.stage === 'handshake') {
      const answer = this.handshake.next(message);
      if (answer !== null) return this.socket.send(answer);
      this.stage = 'panel';
      return this.socket.send(this.codec.frame('D', Buffer.from(`,${this.config.userCode}\n`, 'ascii')));
    }
    if (this.stage === 'panel') this.handlePanel(message);
  }

  private handleCloud(letter: string): void {
    const ask = (kind: 'password' | 'connect'): void => {
      if (this.asked.has(kind)) return;
      this.asked.add(kind);
      this.socket.send(cloudMessage(this.config, kind));
    };
    if (letter === 'w' || letter === 'm') return ask('password');
    if (letter === 'j') {
      // Some clouds answer the first question with the second's answer.
      this.asked.add('password');
      return ask('connect');
    }
    if (letter === 'o' || letter === 'x') return;
    if (letter !== 'u') throw cloudFailure(letter);
    if (this.stage !== 'cloud') return;
    this.stage = 'handshake';
    this.socket.send(cloudMessage(this.config, 'connect', true));
    this.socket.send(this.handshake.start());
  }

  private handlePanel(message: string): void {
    const { type, body } = this.codec.open(message);
    if (type === 'g') return;
    if (type !== 'd') throw this.records.complete ? new PyronixError('offline', 'the panel ended the session') : new PyronixError('credentials', 'the panel refused the login');
    const text = body.toString('utf8');
    if (text.trim() === '') return;
    this.records.take(JSON.parse(text));
    if (this.records.complete) this.events.update(this.records.view());
  }
}
