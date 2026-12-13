/**
 * Electricity cost of the dashboard: the answer of `GET /api/solar` with a tariff (src/tariff/tariff.ts)
 * and the split of the cost among the parts of the house. Pure functions, no DOM.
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

/** What the split needs of a quarter of `GET /api/solar` (`SolarRow` in solar.ts). */
export interface CostRow {
  loadWh: number | null;
  ev: { car: string; wh: number } | null;
  costEur?: number | null;
}

export interface CostSplit {
  heating: number;
  hotWater: number;
  /** Each car's charging, by car name. */
  cars: Record<string, number>;
  /** Everything else: household, and the quarters whose consumption is not known. */
  rest: number;
}

/**
 * The per-kWh cost of each quarter split among the parts of the house in proportion to their energy
 * in that quarter: what the grid gave in a quarter is shared by everything running in it, like the
 * photovoltaic and the batteries. When the measured parts add up to more than the house (the meters
 * are read at slightly different times), they are scaled down to the house; without the house
 * consumption, the cost goes to the rest.
 */
export function splitCost(
  rows: readonly CostRow[],
  heatingKw: readonly (number | null)[],
  hotWaterKw: readonly (number | null)[],
  carNames: readonly string[] = [],
): CostSplit {
  const out: CostSplit = { heating: 0, hotWater: 0, cars: Object.fromEntries(carNames.map((n) => [n, 0])), rest: 0 };
  rows.forEach((r, i) => {
    const cost = r.costEur;
    if (cost === null || cost === undefined || cost === 0) return;
    const houseKwh = r.loadWh === null ? 0 : r.loadWh / 1000;
    if (!(houseKwh > 0)) {
      out.rest += cost;
      return;
    }
    const heating = Math.max(0, (heatingKw[i] ?? 0) / 4);
    const hotWater = Math.max(0, (hotWaterKw[i] ?? 0) / 4);
    const car = r.ev ? Math.max(0, r.ev.wh / 1000) : 0;
    const parts = heating + hotWater + car;
    const scale = parts > houseKwh ? houseKwh / parts : 1;
    const share = (kwh: number) => (cost * kwh * scale) / houseKwh;
    out.heating += share(heating);
    out.hotWater += share(hotWater);
    if (r.ev) out.cars[r.ev.car] = (out.cars[r.ev.car] ?? 0) + share(car);
    out.rest += cost - share(heating) - share(hotWater) - share(car);
  });
  return out;
}

/** Euro with cents, Italian style; below a euro with three decimals so a quarter's cost shows. */
export function euro(value: number, digits?: number): string {
  const d = digits ?? (Math.abs(value) < 1 ? 3 : 2);
  return `${value.toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d })} €`;
}
