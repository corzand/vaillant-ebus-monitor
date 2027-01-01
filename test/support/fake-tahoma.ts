import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const device = (protocol: string, id: string, label: string, uiClass: string, commands: string[], enabled = true) => ({
  deviceURL: `${protocol}://0000-0000-0000/${id}`,
  label,
  enabled,
  available: true,
  states: [],
  definition: { uiClass, commands: commands.map((commandName) => ({ commandName, nparams: 0 })) },
});
const RTS = ['stop', 'identify', 'openConfiguration', 'my', 'close', 'open', 'rest', 'test', 'down', 'up'];

/**
 * A TaHoma's local API on localhost over plain HTTP, for tests and `npm run dev`: three RTS shutters, and
 * next to them what the app must never move. Every request is recorded, with the body of each POST.
 */
export class FakeTahoma {
  readonly token = 'fake-token';
  readonly requests: string[] = [];
  readonly executions: unknown[] = [];
  /** Set to answer everything with this status. */
  broken: number | null = null;
  /** How long each of the next requests waits for its answer, ms. */
  readonly delays: number[] = [];
  readonly devices = [
    device('rts', '103', 'finestra studio', 'SwingingShutter', RTS),
    device('rts', '101', 'portafinestra soggiorno', 'SwingingShutter', RTS),
    device('rts', '102', 'finestra camera', 'RollerShutter', RTS),
    device('rts', '104', 'tolta', 'RollerShutter', RTS, false),
    device('rts', '105', 'tenda del balcone', 'Awning', RTS),
    device('rts', '106', 'luce del cancello', 'Light', ['on', 'off']),
    device('io', '201', 'tapparella io', 'RollerShutter', [...RTS, 'setClosure']),
    device('io', '202', 'tenda', 'Awning', [...RTS, 'deploy']),
    device('internal', 'pod/0', 'Pulsante', 'Pod', ['update']),
  ];
  private server: Server | null = null;

  async start(port = 0): Promise<number> {
    this.server = createServer((req, res) => {
      const path = (req.url ?? '').replace('/enduser-mobile-web/1/enduserAPI', '');
      this.requests.push(`${req.method} ${path}`);
      let text = '';
      req.on('data', (c: Buffer) => (text += c.toString()));
      const delay = this.delays.shift() ?? 0;
      req.on('end', async () => {
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        const answer = (status: number, body: unknown): void => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(body));
        };
        if (this.broken !== null) return answer(this.broken, { error: 'Broken' });
        if (req.headers.authorization !== `Bearer ${this.token}`) return answer(401, { errorCode: 'RESOURCE_ACCESS_DENIED', error: 'Not authenticated.' });
        if (req.method === 'GET' && path === '/setup/devices') return answer(200, this.devices);
        if (req.method === 'GET' && path === '/setup/gateways') return answer(200, [{ gatewayId: '0000-0000-0000' }]);
        if (req.method === 'POST' && path === '/exec/apply') {
          this.executions.push(JSON.parse(text));
          return answer(200, { execId: 'exec-1' });
        }
        answer(404, { error: 'Unknown object.' });
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(port, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }
}
