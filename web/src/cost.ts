/**
 * Electricity cost of the dashboard: the bill of `GET /api/energy` with a tariff (src/tariff/tariff.ts).
 * The split among the parts of the house is the server's (src/analytics/house.ts). Pure, no DOM.
 */

export type Band = 'F1' | 'F2' | 'F3';
export const BANDS: readonly Band[] = ['F1', 'F2', 'F3'];

/** Items of the bill, euro before VAT, and the VAT (src/tariff/tariff.ts). */
export interface CostItems {
  energy: number;
  dispatch: number;
  supplyFixed: number;
  network: number;
  networkFixed: number;
  networkPower: number;
  system: number;
  systemFixed: number;
  excise: number;
  vat: number;
}

/** `cost` of `GET /api/solar`: the period's bill; null without a tariff. */
export interface PeriodCost {
  tariffFrom: number | null;
  from: number | null;
  to: number | null;
  importKwh: number;
  exportKwh: number;
  bands: Record<Band, { kwh: number; eur: number }>;
  items: CostItems;
  variableEur: number;
  fixedEur: number;
  totalEur: number;
  exportEur: number | null;
  last: { ts: number; band: Band; importKwh: number; eur: number; exportKwh: number; exportEur: number | null } | null;
  rates: { eurPerKwh: Record<Band, number>; fixedEurPerDay: number; exportEurPerKwh: Record<Band, number> | null } | null;
  /** Latest month of the regulated charges published by ARERA in use (YYYY-MM); null = the settings' values. */
  regulatedUntil?: string | null;
}

const MONTH_NAMES = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

/** "novembre 2026" from "2026-11". */
export function monthName(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

/** The bill's sections, as Italian bills print them, from the items. */
export function billSections(items: CostItems): { label: string; eur: number }[] {
  return [
    { label: 'Materia energia (energia, dispacciamento, commercializzazione)', eur: items.energy + items.dispatch + items.supplyFixed },
    { label: 'Trasporto e gestione del contatore (quota energia, fissa, potenza)', eur: items.network + items.networkFixed + items.networkPower },
    { label: 'Oneri di sistema', eur: items.system + items.systemFixed },
    { label: 'Accise', eur: items.excise },
    { label: 'IVA', eur: items.vat },
  ];
}

/** Euro with cents, Italian style; below a euro with three decimals so a quarter's cost shows. */
export function euro(value: number, digits?: number): string {
  const d = digits ?? (Math.abs(value) < 1 ? 3 : 2);
  return `${value.toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d })} €`;
}
