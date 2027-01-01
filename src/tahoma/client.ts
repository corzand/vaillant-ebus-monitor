import { readFileSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { PeerCertificate } from 'node:tls';

/**
 * A Somfy TaHoma's local API ("Developer Mode", port 8443): https://github.com/Somfy-Developer/Somfy-TaHoma-Developer-Mode.
 * The token is made in the TaHoma app. It is sent only to a box whose certificate is signed by Overkiz, which
 * makes them (overkiz-root-ca.pem, from https://ca.overkiz.com). The app only reads, but for the shutters'
 * commands in src/control/shutters.ts.
 */

export interface TahomaConfig {
  /** The box's address on the LAN. */
  host: string;
  token: string;
  /** Plain HTTP on this port, for tests and `npm run dev` only: a real box wants HTTPS. */
  httpPort?: number;
}

/** `token`: the box no longer takes the token; `refused`: it answers, but not to this; `offline`: no answer. */
export type TahomaFailure = 'token' | 'refused' | 'offline';

export class TahomaError extends Error {
  readonly kind: TahomaFailure;
  constructor(kind: TahomaFailure, message: string) {
    super(`TaHoma: ${message}`);
    this.kind = kind;
  }
}

const PORT = 8443;
const BASE = '/enduser-mobile-web/1/enduserAPI';
const TIMEOUT_MS = 6_000;
const CA = readFileSync(new URL('./overkiz-root-ca.pem', import.meta.url), 'utf8');

/** The certificate names the box by its PIN, never by the address it is reached at: any TaHoma's name will do. */
export function checkBox(cert: Pick<PeerCertificate, 'subjectaltname'>): Error | undefined {
  return /(^|[\s:])gateway-\d{4}-\d{4}-\d{4}\.local(,|$)/.test(cert.subjectaltname ?? '') ? undefined : new Error('the certificate is not of a TaHoma');
}

/** One request; the answer's JSON, or a TahomaError. */
export function tahomaCall<T>(config: TahomaConfig, method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const headers = { authorization: `Bearer ${config.token}`, accept: 'application/json', ...(text === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }) };
    const options = { host: config.host, path: BASE + path, method, headers };
    const offline = (err: Error): void => reject(new TahomaError('offline', err.message));
    const onResponse = (res: IncomingMessage): void => {
      let answer = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (answer += c));
      res.on('error', offline);
      res.on('end', () => {
        if (res.statusCode === 401 || res.statusCode === 403) return reject(new TahomaError('token', `HTTP ${res.statusCode}, token not accepted`));
        try {
          const parsed = JSON.parse(answer) as T & { error?: string };
          if (res.statusCode === 200) resolve(parsed);
          else reject(new TahomaError('refused', `HTTP ${res.statusCode} ${parsed.error ?? ''}`.trim()));
        } catch {
          reject(new TahomaError('refused', `HTTP ${res.statusCode}, not JSON`));
        }
      });
    };
    const req =
      config.httpPort === undefined
        ? httpsRequest({ ...options, port: PORT, ca: CA, checkServerIdentity: (_host, cert) => checkBox(cert) }, onResponse)
        : httpRequest({ ...options, port: config.httpPort }, onResponse);
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('timeout')));
    req.on('error', offline);
    req.end(text);
  });
}
