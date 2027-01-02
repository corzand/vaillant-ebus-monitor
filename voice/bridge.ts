import { Endpoint, ServerNode, VendorId } from '@matter/main';
import { BridgedDeviceBasicInformationServer } from '@matter/main/behaviors/bridged-device-basic-information';
import { ContactSensorDevice } from '@matter/main/devices/contact-sensor';
import { OnOffPlugInUnitDevice } from '@matter/main/devices/on-off-plug-in-unit';
import { AggregatorEndpoint } from '@matter/main/endpoints/aggregator';

/**
 * The home as a voice assistant sees it, over Matter and inside the home network: a plug for each thing that can be
 * asked, and two sensors that say how it ended. A plug only ever means "do it": it goes off again by itself, and
 * being switched off means nothing, so that "turn everything off" touches neither the alarm nor the gate. What is
 * allowed, and how, is up to the app (src/control/voice.ts).
 */

export type Command = 'gate' | 'set' | 'unset';
export interface Offer {
  gate: boolean;
  area: number | null;
}
export type Result = 'done' | 'repeated' | 'open' | 'unreachable' | 'failed';

/** In the assistant's app they can be renamed; the phrases are made there. */
const PLUGS: Record<Command, string> = { gate: 'Cancello', set: 'Inserisci allarme', unset: 'Disinserisci allarme' };
const SENSORS = { inForce: 'Allarme inserito', wrong: 'Comando non riuscito' };

/** How long a plug stays on, and a sensor open: enough for the assistant to notice. */
const PLUG_MS = 1500;
const SENSOR_MS = 10_000;

const Plug = OnOffPlugInUnitDevice.with(BridgedDeviceBasicInformationServer);
const Sensor = ContactSensorDevice.with(BridgedDeviceBasicInformationServer);
const about = (id: string, name: string) => ({ nodeLabel: name, productName: name, productLabel: name, serialNumber: `casa-${id}`, reachable: true });

export interface BridgeOptions {
  offer: Offer;
  /** Asks the app, and answers when it is known how it ended. */
  ask(command: Command): Promise<Result>;
  log(message: string, details?: object): void;
  /** Amazon looks only at 5540. */
  port?: number;
  plugMs?: number;
  sensorMs?: number;
}

export async function createBridge({ offer, ask, log, port = 5540, plugMs = PLUG_MS, sensorMs = SENSOR_MS }: BridgeOptions) {
  const server = await ServerNode.create({
    id: 'casa',
    network: { port },
    productDescription: { name: 'Casa', deviceType: AggregatorEndpoint.deviceType },
    // The vendor and product numbers set aside for what is not certified.
    basicInformation: { vendorName: 'vaillant-ebus-monitor', vendorId: VendorId(0xfff1), productId: 0x8000, nodeLabel: 'Casa', productName: 'Casa', productLabel: 'Casa', serialNumber: 'casa', uniqueId: 'casa' },
  });
  const aggregator = new Endpoint(AggregatorEndpoint, { id: 'aggregator' });
  await server.add(aggregator);

  const sensor = async (id: keyof typeof SENSORS) => {
    // Closed, as at rest.
    const endpoint = new Endpoint(Sensor, { id, bridgedDeviceBasicInformation: about(id, SENSORS[id]), booleanState: { stateValue: true } });
    await aggregator.add(endpoint);
    await endpoint.set({ booleanState: { stateValue: true } });
    let timer: NodeJS.Timeout | undefined;
    return {
      endpoint,
      async open(): Promise<void> {
        clearTimeout(timer);
        await endpoint.set({ booleanState: { stateValue: false } });
        timer = setTimeout(() => void endpoint.set({ booleanState: { stateValue: true } }), sensorMs);
      },
    };
  };
  const wrong = await sensor('wrong');
  const inForce = offer.area === null ? null : await sensor('inForce');

  const carryOut = async (command: Command): Promise<void> => {
    let result: Result;
    try {
      result = await ask(command);
    } catch (err) {
      log('the app did not answer', { command, error: (err as Error).message });
      result = 'failed';
    }
    log('command', { command, result });
    if (result === 'done' && command === 'set') await inForce?.open();
    else if (result !== 'done' && result !== 'repeated') await wrong.open();
  };

  const plugs = new Map<Command, Endpoint<typeof Plug>>();
  for (const command of ['gate', 'set', 'unset'] as const) {
    if (command === 'gate' ? !offer.gate : offer.area === null) continue;
    const endpoint = new Endpoint(Plug, { id: command, bridgedDeviceBasicInformation: about(command, PLUGS[command]) });
    await aggregator.add(endpoint);
    // Left on by a stop in the wrong moment: not a command. Only what comes after is one.
    await endpoint.set({ onOff: { onOff: false } });
    endpoint.events.onOff.onOff$Changed.on((on: boolean) => {
      if (!on) return;
      setTimeout(() => void endpoint.set({ onOff: { onOff: false } }), plugMs);
      // The assistant has its "ok" at once: it would not wait for the panel.
      void carryOut(command);
    });
    plugs.set(command, endpoint);
  }
  return { server, plugs, wrong: wrong.endpoint, inForce: inForce?.endpoint ?? null };
}
