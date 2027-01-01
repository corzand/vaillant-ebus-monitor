import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';

/**
 * A Philips Hue bridge's local API v2, read only: nothing here can send anything but a GET (the lights'
 * commands are in src/control/lights.ts). The bridge's certificate is self-signed, so it is not checked: the bridge is on the LAN.
 */

export interface HueConfig {
  /** Bridge address on the LAN. */
  host: string;
  /** Application key obtained by pressing the bridge's link button. */
  key: string;
  /** Name of the sensor (device) in the Hue app; unset = the only motion sensor of the bridge. */
  sensor?: string;
  /** Plain HTTP on this port, for tests and `npm run dev` only: a real bridge wants HTTPS. */
  httpPort?: number;
}

export interface HueResource {
  id: string;
  type: string;
  owner?: { rid: string };
  metadata?: { name?: string };
  services?: { rid: string; rtype: string }[];
}

export function hueRequest(config: HueConfig, path: string, accept: string, onResponse: (res: IncomingMessage) => void): ClientRequest {
  const options = { host: config.host, path, method: 'GET', headers: { 'hue-application-key': config.key, accept } };
  return config.httpPort === undefined
    ? httpsRequest({ ...options, rejectUnauthorized: false }, onResponse)
    : httpRequest({ ...options, port: config.httpPort }, onResponse);
}

/** The resources at `path` (`data` of the answer). */
export function hueGet<T = HueResource>(config: HueConfig, path: string, timeoutMs = 10_000): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const req = hueRequest(config, path, 'application/json', (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('error', reject);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body) as { data?: T[]; errors?: { description: string }[] };
          if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode} ${parsed.errors?.[0]?.description ?? ''}`.trim());
          resolve(parsed.data ?? []);
        } catch (err) {
          reject(err);
        }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

/** The sensor named `name`, or the device of the only motion sensor of the bridge. */
export function sensorDevice(devices: readonly HueResource[], name?: string): HueResource {
  if (name) {
    const device = devices.find((d) => d.metadata?.name === name);
    if (!device) throw new Error(`Hue: no device named "${name}"`);
    return device;
  }
  const withMotion = devices.filter((d) => d.services?.some((s) => s.rtype === 'motion'));
  if (withMotion.length !== 1) throw new Error(`Hue: ${withMotion.length} motion sensors, set HUE_MOTION_SENSOR to choose one`);
  return withMotion[0]!;
}

/** The id of one of the sensor's services (motion, temperature, …), if it has it. */
export const serviceOf = (device: HueResource, rtype: string): string | undefined => device.services?.find((s) => s.rtype === rtype)?.rid;
