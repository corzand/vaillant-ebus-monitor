import { metricsOf, type Catalog, type MetricDef, type MetricGroup } from '../catalog/types.ts';
import { EbusdError, TRANSPORT_ERRORS, type EbusdClient, type EbusdErrorKind, type EbusdReading } from '../ebusd/client.ts';
import { mapValue, type ValueProblem } from './mapping.ts';
import type { Stamp, TimeKeeper } from './time-keeper.ts';

export interface MetricProblem {
  key: string;
  problem: ValueProblem | EbusdErrorKind;
  raw?: unknown;
}

export interface RoundResult {
  group: MetricGroup;
  /** Start of the round: one timestamp for all values, so that they can be compared within a row. */
  stamp: Stamp;
  values: Record<string, number | null>;
  /** Messages read (one per message, shared by its fields), whatever the number of attempts. */
  requests: number;
  /** Messages without a value at the end of the round, for any reason (including messages ebusd does not know). */
  failedRequests: number;
  /** Messages where ebusd itself did not answer properly (network, timeout, HTTP error). */
  transportFailures: number;
  /** Messages read a second time because a device did not answer; `recovered` of them got a value. */
  retried: number;
  recovered: number;
  /** Bus signal last reported by ebusd during the round; `null` if ebusd never answered. */
  signal: boolean | null;
  problems: MetricProblem[];
}

export interface PollerOptions {
  /**
   * Wait before reading again the messages of a device that did not answer. The HMU sometimes stops
   * answering for a few seconds (up to 18.7 s seen, 14-16 Nov 2026), and ebusd's own retries,
   * 0.6 s apart, never get through: see NOTES.md, "Timeout delle letture hmu".
   */
  retryDelayMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

type Entry = [string, MetricDef];
type Outcome = { reading: EbusdReading } | { error: EbusdError };

/**
 * Reads all metrics of a group, one GET per distinct ebusd message, sequentially
 * (ebusd serialises bus access anyway, and this keeps the load on the bus spread out).
 *
 * When ebusd answers without a value while the bus has a signal, the device did not answer (ebusd
 * gives no other sign of a bus timeout) or the message is unknown. The remaining messages of that
 * circuit are then not requested, since the device is probably deaf for a few seconds, and all of
 * them are read once more `retryDelayMs` after the first silence. Values read late keep the round's stamp.
 * The second pass asks every message even if the device goes silent again: some of them (State,
 * SetMode, Status01) are seen passively on the bus and come from ebusd's cache without a bus request.
 */
export class Poller {
  private readonly client: EbusdClient;
  private readonly catalog: Catalog;
  private readonly timeKeeper: TimeKeeper;
  private readonly options: PollerOptions;

  constructor(client: EbusdClient, catalog: Catalog, timeKeeper: TimeKeeper, options: Partial<PollerOptions> = {}) {
    this.client = client;
    this.catalog = catalog;
    this.timeKeeper = timeKeeper;
    this.options = {
      retryDelayMs: 20_000,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      ...options,
    };
  }

  async readGroup(group: MetricGroup, maxAgeSec: number): Promise<RoundResult> {
    const stamp = this.timeKeeper.stamp();
    const byMessage = new Map<string, Entry[]>();
    for (const entry of metricsOf(this.catalog, group)) {
      const id = `${entry[1].source.circuit}/${entry[1].source.message}`;
      byMessage.set(id, [...(byMessage.get(id) ?? []), entry]);
    }

    const result: RoundResult = {
      group,
      stamp,
      values: {},
      requests: byMessage.size,
      failedRequests: 0,
      transportFailures: 0,
      retried: 0,
      recovered: 0,
      signal: null,
      problems: [],
    };

    const first = await this.pass([...byMessage.values()], maxAgeSec, result, true);
    if (first.again.length === 0) return result;

    await this.options.sleep(Math.max(0, first.firstSilenceAt + this.options.retryDelayMs - this.options.now()));
    const second = await this.pass(first.again, maxAgeSec, result, false);
    result.retried = first.again.length;
    result.recovered = first.again.length - second.again.length;
    for (const metrics of second.again) this.fail(metrics, second.errors.get(metrics)!, result);
    return result;
  }

  /**
   * Reads each message once. Returns the messages to read again: those the device did not answer,
   * and, with `skipSilent`, those of the same circuit skipped after it.
   */
  private async pass(
    messages: Entry[][],
    maxAgeSec: number,
    result: RoundResult,
    skipSilent: boolean,
  ): Promise<{ again: Entry[][]; errors: Map<Entry[], EbusdError>; firstSilenceAt: number }> {
    const again: Entry[][] = [];
    const errors = new Map<Entry[], EbusdError>();
    const silent = new Set<string>();
    let firstSilenceAt = 0;
    for (const metrics of messages) {
      const source = metrics[0]![1].source;
      if (skipSilent && silent.has(source.circuit)) {
        again.push(metrics);
        continue;
      }
      const outcome = await this.read(source.circuit, source.message, maxAgeSec);
      if ('reading' in outcome) {
        if (outcome.reading.signal !== null) result.signal = outcome.reading.signal;
        this.store(metrics, outcome.reading, result);
        continue;
      }
      const err = outcome.error;
      if (err.signal !== null) result.signal = err.signal;
      if (err.kind === 'not_found' && err.signal === true) {
        if (silent.size === 0) firstSilenceAt = this.options.now();
        silent.add(source.circuit);
        again.push(metrics);
        errors.set(metrics, err);
        continue;
      }
      this.fail(metrics, err, result);
    }
    return { again, errors, firstSilenceAt };
  }

  private async read(circuit: string, message: string, maxAgeSec: number): Promise<Outcome> {
    try {
      return { reading: await this.client.read(circuit, message, maxAgeSec) };
    } catch (err) {
      return { error: err instanceof EbusdError ? err : new EbusdError('network', (err as Error).message) };
    }
  }

  private store(metrics: Entry[], reading: EbusdReading, result: RoundResult): void {
    for (const [key, def] of metrics) {
      const mapped = mapValue(reading.fields, def);
      result.values[key] = mapped.value;
      if (mapped.problem) result.problems.push({ key, problem: mapped.problem, raw: mapped.raw });
    }
  }

  private fail(metrics: Entry[], err: EbusdError, result: RoundResult): void {
    result.failedRequests++;
    if (TRANSPORT_ERRORS.has(err.kind)) result.transportFailures++;
    for (const [key] of metrics) {
      result.values[key] = null;
      result.problems.push({ key, problem: err.kind });
    }
  }
}
