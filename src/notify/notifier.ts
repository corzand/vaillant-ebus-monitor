import type { Logger } from '../log.ts';

export interface Notifier {
  send(subject: string, text: string): Promise<void>;
}

/** Email through the Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
export interface MailConfig {
  /** Key with "sending access" only. */
  apiKey: string;
  /** The default onboarding@resend.dev sender delivers only to the address of the Resend account. */
  from: string;
  to: string;
  apiUrl: string;
}

const SUBJECT_PREFIX = '[Pompa di calore] ';
const SEND_TIMEOUT_MS = 15_000;

/** Without email configuration, messages only go to the log. */
export class LogNotifier implements Notifier {
  private readonly log: Logger;
  constructor(log: Logger) {
    this.log = log;
  }
  async send(subject: string, text: string): Promise<void> {
    this.log('info', 'notification (email not configured)', { subject, text });
  }
}

export class ResendNotifier implements Notifier {
  private readonly config: MailConfig;
  private readonly fetchFn: typeof fetch;

  constructor(config: MailConfig, fetchFn: typeof fetch = fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }

  async send(subject: string, text: string): Promise<void> {
    const res = await this.fetchFn(this.config.apiUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: this.config.from, to: [this.config.to], subject: SUBJECT_PREFIX + subject, text }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Resend HTTP ${res.status}: ${detail.slice(0, 300)}`);
    }
  }
}

/**
 * Never throws (a failed email must not stop the app) and caps the number of messages per hour,
 * so that a recurring problem cannot flood the mailbox.
 */
export class SafeNotifier implements Notifier {
  private readonly inner: Notifier;
  private readonly log: Logger;
  private readonly maxPerHour: number;
  private readonly now: () => number;
  private sent: number[] = [];
  private suppressed = 0;

  constructor(inner: Notifier, log: Logger, maxPerHour = 10, now: () => number = Date.now) {
    this.inner = inner;
    this.log = log;
    this.maxPerHour = maxPerHour;
    this.now = now;
  }

  async send(subject: string, text: string): Promise<void> {
    const t = this.now();
    this.sent = this.sent.filter((s) => t - s < 3_600_000);
    if (this.sent.length >= this.maxPerHour) {
      this.suppressed++;
      this.log('warn', 'notification suppressed (hourly limit)', { subject, suppressed: this.suppressed });
      return;
    }
    this.sent.push(t);
    const note = this.suppressed > 0 ? `\n\n(${this.suppressed} notifiche precedenti non inviate per il limite orario)` : '';
    try {
      await this.inner.send(subject, text + note);
      this.suppressed = 0;
    } catch (err) {
      this.log('error', 'notification failed', { subject, error: (err as Error).message });
    }
  }
}

export function createNotifier(config: MailConfig | undefined, log: Logger): Notifier {
  return new SafeNotifier(config ? new ResendNotifier(config) : new LogNotifier(log), log);
}
