import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/** On a Mac on this computer only: nothing of a test is announced in the home. Elsewhere the local interface has no multicast. */
const INTERFACE = process.platform === 'darwin' ? 'lo0' : '';

const { Environment, LogLevel, Logger, ServerNode } = await import('@matter/main');
const { BooleanStateClient } = await import('@matter/main/behaviors/boolean-state');
const { BridgedDeviceBasicInformationClient } = await import('@matter/main/behaviors/bridged-device-basic-information');
const { OnOffClient } = await import('@matter/main/behaviors/on-off');

const BUNDLE = fileURLToPath(new URL('../dist/voice.mjs', import.meta.url));
const TOKEN = 't'.repeat(40);

/** The bridge as it runs on the Pi, between an app that only notes what it is asked and an assistant that pairs with it. */
describe('the bridge, from an assistant to the app', () => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-'));
  const asked: string[] = [];
  let answer = 'done';
  let app: Server;
  let bridge: ChildProcess;
  let said = '';
  let assistant: InstanceType<typeof ServerNode>;
  /** What the assistant sees, by name. */
  const seen = new Map<string, any>();

  async function until(check: () => boolean, what: string, ms = 10_000): Promise<void> {
    for (const end = Date.now() + ms; !check(); ) {
      if (Date.now() > end || (bridge.exitCode !== null && what !== 'stopped')) assert.fail(`never: ${what}\n${said.slice(-1500)}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  function start(): void {
    const { port } = app.address() as AddressInfo;
    said = '';
    bridge = fork(BUNDLE, [], { silent: true, execArgv: ['--disable-warning=ExperimentalWarning'], env: { ...process.env, VOICE_TOKEN: TOKEN, VOICE_APP_URL: `http://127.0.0.1:${port}`, VOICE_STORAGE: join(dir, 'bridge'), VOICE_INTERFACE: INTERFACE } });
    for (const s of [bridge.stdout!, bridge.stderr!]) s.on('data', (d) => (said += d));
  }
  const on = (name: string): boolean => seen.get(name).stateOf(OnOffClient).onOff;
  const closed = (name: string): boolean => seen.get(name).stateOf(BooleanStateClient).stateValue;
  const turn = (name: string, to: 'on' | 'off') => seen.get(name).commandsOf(OnOffClient)[to]();

  before(async () => {
    app = createServer(async (req, res) => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(404).end();
      let text = '';
      for await (const d of req) text += d;
      if (req.method === 'POST') asked.push(JSON.parse(text).command);
      res.writeHead(200).end(JSON.stringify(req.method === 'POST' ? { result: answer } : { gate: true, area: 2 }));
    });
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
    start();
    await until(() => said.includes('to pair it'), 'the code');
    const pairingCode = /"code":"(\d{11})"/.exec(said)![1]!;

    Logger.level = LogLevel.ERROR;
    Environment.default.vars.set('storage.path', join(dir, 'assistant'));
    if (INTERFACE) Environment.default.vars.set('mdns.networkinterface', INTERFACE);
    assistant = await ServerNode.create({ id: 'assistant', network: { port: 5541 }, commissioning: { enabled: false } });
    await assistant.start();
    const node = await assistant.peers.commission({ pairingCode, timeout: 20_000 } as any);
    for (const e of (node as any).endpoints) {
      const name = e.maybeStateOf(BridgedDeviceBasicInformationClient)?.nodeLabel;
      if (name) seen.set(name, e);
    }
  });
  after(async () => {
    await assistant?.close();
    bridge?.kill();
    app?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('shows a plug for each command, and two sensors at rest', () => {
    assert.deepEqual([...seen.keys()].sort(), ['Allarme inserito', 'Cancello', 'Comando non riuscito', 'Disinserisci allarme', 'Inserisci allarme']);
    assert.deepEqual([on('Cancello'), on('Inserisci allarme'), on('Disinserisci allarme'), closed('Allarme inserito'), closed('Comando non riuscito')], [false, false, false, true, true]);
  });

  it('asks the app once when a plug is switched on, and lets it go off', async () => {
    await turn('Cancello', 'on');
    await until(() => asked.length === 1 && on('Cancello'), 'asked');
    await until(() => !on('Cancello'), 'off again');
    await turn('Cancello', 'on');
    await until(() => asked.length === 2, 'asked again');
    assert.deepEqual(asked, ['gate', 'gate']);
    assert.ok(closed('Comando non riuscito'));
  });

  it('takes no command from a plug that is switched off', async () => {
    asked.length = 0;
    for (const name of ['Cancello', 'Inserisci allarme', 'Disinserisci allarme']) await turn(name, 'off');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(asked, []);
  });

  it('says how it ended with the sensors', async () => {
    asked.length = 0;
    await turn('Inserisci allarme', 'on');
    await until(() => !closed('Allarme inserito'), 'set');
    assert.ok(closed('Comando non riuscito'));
    answer = 'open';
    await turn('Disinserisci allarme', 'on');
    await until(() => !closed('Comando non riuscito'), 'not done');
    assert.deepEqual(asked, ['set', 'unset']);
  });

  it('comes back paired after a restart, and gives no command by itself', async () => {
    asked.length = 0;
    answer = 'done';
    bridge.kill();
    await until(() => bridge.exitCode !== null || bridge.signalCode !== null, 'stopped');
    start();
    await until(() => said.includes('"paired":true'), 'paired');
    assert.ok(!said.includes('"code"'), 'no code to pair it again');
    await turn('Cancello', 'on');
    await until(() => asked.length === 1, 'asked');
    assert.deepEqual(asked, ['gate']);
  });
});
