/** Raw field values of one ebusd message, keyed by field name. */
export type EbusdFields = Record<string, unknown>;

export interface EbusdReading {
  fields: EbusdFields;
  /** `global.signal` of the answer: whether ebusd currently sees a signal on the bus. */
  signal: boolean | null;
}

export type EbusdErrorKind = 'not_found' | 'http' | 'timeout' | 'network' | 'invalid_response';

/** Failures where ebusd itself could not be reached or did not answer properly. */
export const TRANSPORT_ERRORS: ReadonlySet<EbusdErrorKind> = new Set(['http', 'timeout', 'network', 'invalid_response']);

export class EbusdError extends Error {
  readonly kind: EbusdErrorKind;
  /** Bus signal reported by ebusd when it did answer (e.g. a `not_found`). */
  readonly signal: boolean | null;
  constructor(kind: EbusdErrorKind, message: string, signal: boolean | null = null) {
    super(message);
    this.name = 'EbusdError';
    this.kind = kind;
    this.signal = signal;
  }
}

/**
 * Read-only client of the ebusd HTTP JSON API (`--httpport`).
 * It only ever issues GET requests on `/data/...`: it has no way to write to the bus.
 */
export class EbusdClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, timeoutMs = 10_000) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  /**
   * Reads one message. `maxAgeSec` lets ebusd answer from its cache when the value is recent enough
   * (e.g. seen passively on the bus); otherwise ebusd reads it from the bus.
   */
  async read(circuit: string, message: string, maxAgeSec: number): Promise<EbusdReading> {
    const url = `${this.baseUrl}/data/${encodeURIComponent(circuit)}/${encodeURIComponent(message)}?maxage=${maxAgeSec}&exact`;
    let response: Response;
    try {
      response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'TimeoutError') throw new EbusdError('timeout', `ebusd timeout on ${circuit}/${message}`);
      throw new EbusdError('network', `ebusd unreachable: ${(err as Error).message}`);
    }
    if (!response.ok) throw new EbusdError('http', `ebusd HTTP ${response.status} on ${circuit}/${message}`);

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new EbusdError('invalid_response', `ebusd returned invalid JSON on ${circuit}/${message}`);
    }
    return extractReading(body, circuit, message);
  }
}

/**
 * Extracts `{ field: value }` from ebusd's
 * `{ circuit: { messages: { name: { fields: { f: { value } } } } }, global: { signal } }`.
 * A message ebusd does not know, or has never seen (no `fields`), is `not_found`.
 */
export function extractReading(body: unknown, circuit: string, message: string): EbusdReading {
  const root = asRecord(body);
  const rawSignal = asRecord(root?.['global'])?.['signal'];
  const signal = typeof rawSignal === 'boolean' ? rawSignal : null;
  const msg = asRecord(asRecord(root?.[circuit])?.['messages'])?.[message];
  const fields = asRecord(asRecord(msg)?.['fields']);
  if (!fields) throw new EbusdError('not_found', `message ${circuit}/${message} not available`, signal);
  const result: EbusdFields = {};
  for (const [name, field] of Object.entries(fields)) result[name] = asRecord(field)?.['value'] ?? null;
  return { fields: result, signal };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
