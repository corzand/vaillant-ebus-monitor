import { connect } from 'node:net';
import { CMD_STATUS, decodeFrames, openPayload, readRequest, SWITCH_DP, switchRequest } from './protocol.ts';

export interface PlugConfig {
  host: string;
  /** 6668 on real plugs; another port only for tests and `npm run dev`. */
  port: number;
  deviceId: string;
  /** 16-character local key, from the Tuya cloud. */
  localKey: string;
  timeoutMs: number;
}

export interface PlugReading {
  powerW: number;
  /** null when the device does not measure it. */
  voltageV: number | null;
  currentA: number | null;
  /** The relay, when the device tells it with the power; not stored. */
  on?: boolean;
}

/**
 * One reading of a Tuya 3.3 power-monitoring plug on the LAN: connect, ask for power, voltage and
 * current (read-only data points), wait for the status frame, close. A plug accepts one local
 * connection at a time, so the connection is never kept open.
 */
export function readPlug(config: PlugConfig, now: number = Math.floor(Date.now() / 1000)): Promise<PlugReading> {
  const key = Buffer.from(config.localKey, 'utf8');
  if (key.length !== 16) return Promise.reject(new Error('Tuya local key must be 16 characters'));
  return new Promise((resolve, reject) => {
    const socket = connect({ host: config.host, port: config.port });
    let buffer: Buffer = Buffer.alloc(0);
    let settled = false;
    const finish = (err: Error | null, reading?: PlugReading) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(reading!);
    };
    const timer = setTimeout(() => finish(new Error(`plug ${config.host}: no answer in ${config.timeoutMs} ms`)), config.timeoutMs);
    socket.on('connect', () => socket.write(readRequest(key, config.deviceId, 1, now)));
    socket.on('error', (err) => finish(new Error(`plug ${config.host}: ${err.message}`)));
    socket.on('close', () => finish(new Error(`plug ${config.host}: connection closed before the values`)));
    socket.on('data', (chunk: Buffer) => {
      try {
        const { frames, rest } = decodeFrames(Buffer.concat([buffer, chunk]));
        buffer = rest;
        for (const frame of frames) {
          if (frame.cmd !== CMD_STATUS) continue;
          const reading = parseStatus(openPayload(key, frame.payload));
          if (reading) return finish(null, reading);
        }
      } catch (err) {
        finish(new Error(`plug ${config.host}: ${(err as Error).message}`));
      }
    });
  });
}

/**
 * Values of a status frame: dp 19 power in 0.1 W, dp 20 voltage in 0.1 V, dp 18 current in mA
 * (scales of the Teckin SP22 / BlitzWolf SHP2 family). null when one of them is missing.
 */
export function parseStatus(body: unknown): PlugReading | null {
  const dps = (body as { dps?: Record<string, unknown> } | null)?.dps;
  const power = dps?.['19'];
  const voltage = dps?.['20'];
  const current = dps?.['18'];
  if (typeof power !== 'number' || typeof voltage !== 'number' || typeof current !== 'number') return null;
  return { powerW: power / 10, voltageV: voltage / 10, currentA: current / 1000 };
}

/**
 * Switches a plug on or off (data point 1 only) and answers the state the plug reports, or null when
 * it only acknowledged: the caller then checks the power. Only the recirculation controller calls it.
 */
export function switchPlug(config: PlugConfig, on: boolean, now: number = Math.floor(Date.now() / 1000)): Promise<boolean | null> {
  const key = Buffer.from(config.localKey, 'utf8');
  if (key.length !== 16) return Promise.reject(new Error('Tuya local key must be 16 characters'));
  return new Promise((resolve, reject) => {
    const socket = connect({ host: config.host, port: config.port });
    let buffer: Buffer = Buffer.alloc(0);
    let acked = false;
    let settled = false;
    const finish = (err: Error | null, state?: boolean | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(state ?? null);
    };
    // The status frame usually follows the acknowledgement at once; without it, the acknowledgement is enough.
    const timer = setTimeout(() => (acked ? finish(null, null) : finish(new Error(`plug ${config.host}: no answer in ${config.timeoutMs} ms`))), config.timeoutMs);
    socket.on('connect', () => socket.write(switchRequest(key, config.deviceId, 1, now, on)));
    socket.on('error', (err) => finish(new Error(`plug ${config.host}: ${err.message}`)));
    socket.on('close', () => (acked ? finish(null, null) : finish(new Error(`plug ${config.host}: connection closed before an answer`))));
    socket.on('data', (chunk: Buffer) => {
      try {
        const { frames, rest } = decodeFrames(Buffer.concat([buffer, chunk]));
        buffer = rest;
        for (const frame of frames) {
          if (frame.retcode !== null && frame.retcode !== 0) return finish(new Error(`plug ${config.host}: refused (code ${frame.retcode})`));
          if (frame.cmd !== CMD_STATUS) {
            acked = true;
            continue;
          }
          const dps = (openPayload(key, frame.payload) as { dps?: Record<string, unknown> } | null)?.dps;
          const state = dps?.[SWITCH_DP];
          if (typeof state === 'boolean') return finish(null, state);
        }
      } catch (err) {
        finish(new Error(`plug ${config.host}: ${(err as Error).message}`));
      }
    });
  });
}
