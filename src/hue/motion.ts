import type { Logger } from '../log.ts';
import { hueGet, hueRequest, sensorDevice, serviceOf, type HueConfig, type HueResource } from './bridge.ts';

/**
 * Motion from a Philips Hue sensor, read from the bridge's local API v2 (read only: GET and the event
 * stream). The bridge pushes each change as a server-sent event; the stream is opened again when it ends.
 */

const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 300_000;

/** The motion service of the sensor named `name` (or of the only motion sensor). */
export function motionServiceId(devices: readonly HueResource[], name?: string): string {
  const service = serviceOf(sensorDevice(devices, name), 'motion');
  if (!service) throw new Error(`Hue: "${name}" has no motion sensor`);
  return service;
}

/** Motion detected (true) in a batch of events of the stream, for one motion service. */
export function motionsIn(events: unknown, serviceId: string): boolean {
  if (!Array.isArray(events)) return false;
  return events.some(
    (e) =>
      Array.isArray(e?.data) &&
      e.data.some((d: { id?: string; type?: string; motion?: { motion?: boolean; motion_report?: { motion?: boolean } } }) => {
        if (d?.type !== 'motion' || d.id !== serviceId) return false;
        return (d.motion?.motion_report?.motion ?? d.motion?.motion) === true;
      }),
  );
}

export class HueMotion {
  private readonly config: HueConfig;
  private readonly onMotion: () => void;
  private readonly log: Logger;
  private serviceId: string | null = null;
  private stopped = false;
  private delay = RETRY_MIN_MS;
  private retry: NodeJS.Timeout | null = null;
  private abort: (() => void) | null = null;
  private streaming = false;

  constructor(config: HueConfig, onMotion: () => void, log: Logger) {
    this.config = config;
    this.onMotion = onMotion;
    this.log = log;
  }

  start(): void {
    this.stopped = false;
    void this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.abort?.();
  }

  /** The event stream is open. */
  isStreaming(): boolean {
    return this.streaming;
  }

  private async open(): Promise<void> {
    if (this.stopped) return;
    try {
      if (!this.serviceId) {
        this.serviceId = motionServiceId(await hueGet(this.config, '/clip/v2/resource/device'), this.config.sensor);
      }
      await this.stream(this.serviceId);
    } catch (err) {
      this.log('warn', 'hue bridge not reachable', { error: (err as Error).message });
    }
    this.streaming = false;
    if (this.stopped) return;
    this.retry = setTimeout(() => void this.open(), this.delay);
    this.delay = Math.min(this.delay * 2, RETRY_MAX_MS);
  }

  /** Reads the event stream until it ends. */
  private stream(serviceId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = hueRequest(this.config, '/eventstream/clip/v2', 'text/event-stream', (res) => {
        if (res.statusCode !== 200) return reject(new Error(`event stream: HTTP ${res.statusCode}`));
        this.streaming = true;
        this.delay = RETRY_MIN_MS;
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            try {
              if (motionsIn(JSON.parse(line.slice(5)), serviceId)) this.onMotion();
            } catch {
              // A line that is not JSON: skipped.
            }
          }
        });
        res.on('close', resolve);
      });
      // A quiet house sends nothing for a long time: after this the stream is simply opened again,
      // so that a connection that died without notice is never kept.
      req.setTimeout(10 * 60_000, () => req.destroy());
      req.on('error', (err) => (this.streaming ? resolve() : reject(err)));
      this.abort = () => req.destroy();
      req.end();
    });
  }
}
