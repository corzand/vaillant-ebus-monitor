import { fmt } from './dom';
import type { Catalog } from './types';

let catalog: Catalog = {};

/** The catalog of the metrics, read once at start. */
export function setCatalog(c: Catalog): void {
  catalog = c;
}

export const getCatalog = (): Catalog => catalog;
export const label = (key: string) => catalog[key]?.label ?? key;

export const SHORT_LABELS: Record<string, string> = {
  heatCurve: 'curva',
  zone1DayTemp: 'giorno',
  zone1NightTemp: 'notte',
  minFlowTemp: 'mand. min',
  maxFlowTemp: 'mand. max',
  outdoorShutdownTemp: 'AT',
  operatingMode: 'modo',
  autoOffMode: 'autospegn.',
  roomActivation: 'att. ambiente',
  curveAdaptation: 'adatt. curva',
};
export const paramDigits = (key: string) => (key === 'heatCurve' ? 2 : key.endsWith('Mode') ? 0 : 1);
/** Names of the states of the parameters stored as numbers (catalog `states`), as the VRC 700 display shows them. */
export const STATE_NAMES: Record<string, Record<number, string>> = {
  operatingMode: { 0: 'Spento', 1: 'Auto', 2: 'Giorno', 3: 'Notte' },
  autoOffMode: { 0: 'Eco', 1: 'Notte' },
  roomActivation: { 0: 'Nessuno', 1: 'Modulazione', 2: 'Termostato' },
  curveAdaptation: { 0: 'no', 1: 'sì' },
};
export const paramValue = (key: string, value: number | null | undefined) =>
  value === null || value === undefined ? '—' : (STATE_NAMES[key]?.[value] ?? fmt(value, paramDigits(key)));
