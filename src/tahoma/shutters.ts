import { tahomaCall, type TahomaConfig } from './client.ts';

/**
 * The RTS shutters a TaHoma knows. RTS is one way: a shutter never says where it is, nor whether it got a
 * command. Nothing else of the box is listed: not an awning, which must not be opened in the wind by someone
 * who is not there, nor the devices that do report their position.
 */

/**
 * What a shutter may be told, and nothing else: the box also offers commands that change its settings, and
 * "my", which to a moving shutter is a second "stop".
 */
export const MOVES = ['open', 'stop', 'close'] as const;
export type Move = (typeof MOVES)[number];

export interface Shutter {
  /** The device's number in the box. */
  id: string;
  name: string;
  /** Its address in the box, which holds the box's PIN: it stays in the app. */
  url: string;
}

export interface TahomaDevice {
  deviceURL: string;
  label?: string;
  enabled?: boolean;
  definition?: { uiClass?: string; commands?: { commandName: string }[] };
}

const SHUTTER_CLASSES: readonly (string | undefined)[] = ['SwingingShutter', 'RollerShutter', 'AdjustableSlatsRollerShutter', 'Shutter'];

export function shuttersOf(devices: readonly TahomaDevice[]): Shutter[] {
  return devices
    .filter((d) => d.deviceURL.startsWith('rts://') && d.enabled !== false && SHUTTER_CLASSES.includes(d.definition?.uiClass))
    .filter((d) => MOVES.every((m) => d.definition?.commands?.some((c) => c.commandName === m)))
    .map((d) => ({ id: d.deviceURL.split('/').at(-1)!, name: d.label ?? 'Persiana', url: d.deviceURL }))
    .sort((a, b) => a.name.localeCompare(b.name, 'it', { numeric: true }));
}

export const readShutters = async (config: TahomaConfig): Promise<Shutter[]> => shuttersOf(await tahomaCall<TahomaDevice[]>(config, 'GET', '/setup/devices'));
