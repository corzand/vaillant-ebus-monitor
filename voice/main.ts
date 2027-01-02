import { request } from 'node:http';
import { Environment, LogLevel, Logger } from '@matter/main';
import { createBridge, type Command, type Offer, type Result } from './bridge.ts';

/**
 * The bridge as a process of its own, next to the app and on the same computer: it needs the home network itself
 * (multicast, IPv6, port 5540), which the app's container does not have. It holds no rule and no secret of the panel,
 * only VOICE_TOKEN for the app's /api/voice.
 */

const token = process.env['VOICE_TOKEN'];
const app = new URL(process.env['VOICE_APP_URL'] || 'http://127.0.0.1:3000');
const log = (message: string, details: object = {}): void => console.log(JSON.stringify({ time: new Date().toISOString(), message: `voice: ${message}`, ...details }));
/** An area may count down for minutes: the app has its own limits, all shorter than this. */
const ANSWER_MS = 5 * 60_000;
const RETRY_MS = 10_000;

if (!token) {
  log('VOICE_TOKEN is not set: the app would take no command');
  process.exit(1);
}

/** With `fetch` an answer that takes long is cut by its own limits. */
function call(method: 'GET' | 'POST', body?: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = request(new URL('/api/voice', app), { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, timeout: ANSWER_MS }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (d) => (text += d));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
        try {
          resolve(JSON.parse(text));
        } catch {
          reject(new Error('unexpected answer'));
        }
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('no answer in time')));
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

async function offered(): Promise<Offer> {
  for (let told = false; ; told = true) {
    try {
      return (await call('GET')) as Offer;
    } catch (err) {
      if (!told) log('waiting for the app', { error: (err as Error).message });
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
}

Logger.level = LogLevel.NOTICE;
const environment = Environment.default;
environment.vars.set('storage.path', process.env['VOICE_STORAGE'] || './data/voice');
// On a computer with Docker the others are its bridges, where no assistant is.
if (process.env['VOICE_INTERFACE']) environment.vars.set('mdns.networkinterface', process.env['VOICE_INTERFACE']);

const offer = await offered();
const { server } = await createBridge({ offer, log, ask: async (command: Command) => ((await call('POST', { command })) as { result: Result }).result });
await server.start();
const { commissioned } = server.state.commissioning;
log('started', { offer, paired: commissioned });
// The code to pair it: whoever has it, inside the home network, may pair until somebody has.
if (!commissioned) log('to pair it, type this code in the app of the assistant', { code: server.state.commissioning.pairingCodes.manualPairingCode, qr: server.state.commissioning.pairingCodes.qrPairingCode });
server.lifecycle.commissioned.on(() => log('paired'));
server.lifecycle.decommissioned.on(() => log('no longer paired'));

const stop = (): void => void server.close().finally(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
