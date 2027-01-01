import { randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import type { PlugReading } from './plug.ts';
import {
  CMD35_CONTROL,
  CMD35_HELLO,
  CMD35_HELLO_ANSWER,
  CMD35_HELLO_DONE,
  CMD35_QUERY,
  CMD35_REFRESH,
  decodeFrame35,
  encodeFrame35,
  helloDone,
  openBody35,
  openHelloAnswer,
  outletSwitchBody,
  REFRESH_BODY,
  sessionKey,
  type Body35,
  type Outlet,
} from './protocol35.ts';

/**
 * A Tuya 3.5 power strip with a switch per outlet and one meter for all of them (Offgridtec Smart 3-Way),
 * feeding the water heater and its recirculation pump. The meter gives only the total, so the two are
 * told apart by the pump's switch: the pump draws `recircW` while its outlet is on, and the rest of the
 * total is the water heater's. Anything on another outlet counts as water heater.
 *
 * An outlet with nothing plugged in can be the "away" switch, turned on and off by a voice assistant through
 * the strip's own app: read here, switched off when somebody is back, and on only when a person asks from
 * the watch (src/control/away.ts).
 */
export interface StripConfig {
  host: string;
  /** 6668 on real strips; another port only for tests. */
  port: number;
  /** 16-character local key, from the Tuya cloud. */
  localKey: string;
  timeoutMs: number;
  dhwOutlet?: Outlet;
  /** The only outlet this app may switch on and off. */
  recircOutlet?: Outlet;
  /** The "away" switch: an empty outlet, on while nobody is at home. */
  awayOutlet?: Outlet;
  /** What the recirculation pump draws when on, W. */
  recircW: number;
}

export interface StripStatus {
  outlets: Record<Outlet, boolean>;
  powerW: number;
  voltageV: number;
  /** Protections that tripped (too much current, voltage or power), as a bit map; 0 when all is well. */
  fault: number;
}

/** A device read through something else than its own address (an outlet of the strip). */
export interface Meter {
  timeoutMs: number;
  read(): Promise<PlugReading>;
}

type Send = (cmd: number, plain: Buffer) => void;

export class PowerStrip {
  private readonly config: StripConfig;
  /** One connection at a time: readings and commands wait for each other. */
  private queue: Promise<unknown> = Promise.resolve();
  /** The reading under way, shared by the water heater and the pump. */
  private reading: Promise<StripStatus> | null = null;
  private away: boolean | null = null;

  constructor(config: StripConfig) {
    if (config.recircOutlet !== undefined && config.recircOutlet === config.dhwOutlet) throw new Error('Power strip: the pump and the water heater need different outlets');
    if (config.awayOutlet !== undefined && (config.awayOutlet === config.dhwOutlet || config.awayOutlet === config.recircOutlet)) throw new Error('Power strip: the "away" switch needs an outlet of its own');
    this.config = config;
  }

  status(): Promise<StripStatus> {
    this.reading ??= this.serial(async () => {
      const status = await readStrip(this.config);
      if (this.config.awayOutlet !== undefined) this.away = status.outlets[this.config.awayOutlet];
      return status;
    }).finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  /** The water heater or the pump as a meter of its own; undefined when it is not on the strip. */
  meter(device: 'dhw' | 'recirc'): Meter | undefined {
    const outlet = device === 'dhw' ? this.config.dhwOutlet : this.config.recircOutlet;
    if (outlet === undefined) return undefined;
    return { timeoutMs: this.config.timeoutMs, read: async () => outletReading(await this.status(), device, this.config) };
  }

  /** Switches the recirculation pump's outlet, and never another, and answers the state the strip then reports. */
  switchPump(on: boolean, now: number = Math.floor(Date.now() / 1000)): Promise<boolean | null> {
    const outlet = this.config.recircOutlet;
    if (outlet === undefined) return Promise.reject(new Error('Refused: no outlet set for the recirculation pump'));
    return this.serial(() => switchOutlet(this.config, outlet, on, now));
  }

  /** The water heater's outlet, and the strip's faults. */
  async waterHeaterState(): Promise<{ on: boolean; fault: number }> {
    const outlet = this.waterHeaterOutlet();
    const status = await this.status();
    return { on: status.outlets[outlet], fault: status.fault };
  }

  /**
   * Switches the water heater's outlet on and answers the state then reported. There is no way to switch
   * it off from here, on purpose (src/control/outlet-guard.ts).
   */
  async turnOnWaterHeater(now: number = Math.floor(Date.now() / 1000)): Promise<boolean> {
    const outlet = this.waterHeaterOutlet();
    return this.serial(() => switchOutlet(this.config, outlet, true, now));
  }

  /** The "away" switch as last seen, by a reading or by the command below; null before the first one, or without such an outlet. */
  awayOn(): boolean | null {
    return this.away;
  }

  /** Switches the "away" switch off, and answers the state then reported. */
  turnOffAway(now: number = Math.floor(Date.now() / 1000)): Promise<boolean> {
    return this.switchAway(false, now);
  }

  /** Switches it on: only for a person who says they are going out (AwaySwitch.set). */
  turnOnAway(now: number = Math.floor(Date.now() / 1000)): Promise<boolean> {
    return this.switchAway(true, now);
  }

  private async switchAway(on: boolean, now: number): Promise<boolean> {
    const outlet = this.config.awayOutlet;
    if (outlet === undefined) throw new Error('Refused: no outlet set for the "away" switch');
    return this.serial(async () => (this.away = await switchOutlet(this.config, outlet, on, now)));
  }

  private waterHeaterOutlet(): Outlet {
    if (this.config.dhwOutlet === undefined) throw new Error('Refused: no outlet set for the water heater');
    return this.config.dhwOutlet;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }
}

/** The share of one device: the pump by its switch, the water heater as the rest of the total. */
export function outletReading(status: StripStatus, device: 'dhw' | 'recirc', config: Pick<StripConfig, 'dhwOutlet' | 'recircOutlet' | 'recircW'>): PlugReading {
  const isOn = (outlet: Outlet | undefined) => outlet !== undefined && status.outlets[outlet];
  const pumpW = isOn(config.recircOutlet) ? config.recircW : 0;
  const on = isOn(device === 'dhw' ? config.dhwOutlet : config.recircOutlet);
  const powerW = device === 'recirc' ? pumpW : on ? Math.max(0, Math.round((status.powerW - pumpW) * 10) / 10) : 0;
  return { powerW, voltageV: status.voltageV, currentA: null, on };
}

/**
 * One reading: the state of every data point, then a refresh of current, power and voltage. The state
 * alone is not enough: the strip answers it from memory, with a power that can be minutes old (29 Dec 2026).
 */
function readStrip(config: StripConfig): Promise<StripStatus> {
  const dps: Record<string, unknown> = {};
  return session(
    config,
    (send) => send(CMD35_QUERY, Buffer.from('{}')),
    (cmd, body, send) => {
      Object.assign(dps, body.dps);
      if (cmd === CMD35_QUERY) send(CMD35_REFRESH, REFRESH_BODY);
      // The fresh values that changed come just before this acknowledgement.
      if (cmd !== CMD35_REFRESH) return undefined;
      const status = parseStrip(dps);
      if (!status) throw new Error('no switches or power in the answer');
      return status;
    },
  );
}

/** Scales as on the plugs: dp 19 power in 0.1 W, dp 20 voltage in 0.1 V; dps 1–3 the switches, dp 26 the faults. */
export function parseStrip(dps: Record<string, unknown>): StripStatus | null {
  const { '1': one, '2': two, '3': three, '19': power, '20': voltage, '26': fault } = dps;
  if (typeof one !== 'boolean' || typeof two !== 'boolean' || typeof three !== 'boolean' || typeof power !== 'number' || typeof voltage !== 'number') return null;
  return { outlets: { 1: one, 2: two, 3: three }, powerW: power / 10, voltageV: voltage / 10, fault: typeof fault === 'number' ? fault : 0 };
}

function switchOutlet(config: StripConfig, outlet: Outlet, on: boolean, now: number): Promise<boolean> {
  return session(
    config,
    (send) => send(CMD35_CONTROL, outletSwitchBody(outlet, on, now)),
    (cmd, body, send) => {
      const state = body.dps?.[String(outlet)];
      if (typeof state === 'boolean') return state;
      // Acknowledged without the new state: asked for.
      if (cmd === CMD35_CONTROL) send(CMD35_QUERY, Buffer.from('{}'));
      return undefined;
    },
  );
}

/**
 * One connection: handshake, `start`, then each frame to `onFrame` until it answers a value. A refused
 * request, a wrong key or silence for longer than the timeout reject.
 */
function session<T>(config: StripConfig, start: (send: Send) => void, onFrame: (cmd: number, body: Body35, send: Send) => T | undefined): Promise<T> {
  const localKey = Buffer.from(config.localKey, 'utf8');
  if (localKey.length !== 16) return Promise.reject(new Error('Tuya local key must be 16 characters'));
  return new Promise((resolve, reject) => {
    const socket = connect({ host: config.host, port: config.port });
    const nonce = randomBytes(16);
    let key: Buffer = localKey;
    let open = false;
    let seq = 0;
    let buffer: Buffer = Buffer.alloc(0);
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn();
    };
    const fail = (why: string) => settle(() => reject(new Error(`power strip ${config.host}: ${why}`)));
    const timer = setTimeout(() => fail(`no answer in ${config.timeoutMs} ms`), config.timeoutMs);
    const send: Send = (cmd, plain) => void socket.write(encodeFrame35(key, ++seq, cmd, plain));
    socket.on('connect', () => send(CMD35_HELLO, nonce));
    socket.on('error', (err) => fail(err.message));
    socket.on('close', () => fail('connection closed before the answer'));
    socket.on('data', (chunk: Buffer) => {
      try {
        buffer = Buffer.concat([buffer, chunk]);
        for (let next = decodeFrame35(key, buffer); next && !settled; next = decodeFrame35(key, buffer)) {
          buffer = next.rest;
          const { cmd, plain } = next.frame;
          if (!open) {
            if (cmd !== CMD35_HELLO_ANSWER) continue;
            const remote = openHelloAnswer(localKey, nonce, plain);
            send(CMD35_HELLO_DONE, helloDone(localKey, remote));
            key = sessionKey(localKey, nonce, remote);
            open = true;
            start(send);
            continue;
          }
          const body = openBody35(plain);
          if (body.retcode !== null && body.retcode !== 0) return fail(`refused (code ${body.retcode})`);
          const value = onFrame(cmd, body, send);
          if (value !== undefined) return settle(() => resolve(value));
        }
      } catch (err) {
        fail((err as Error).message);
      }
    });
  });
}
