/** Answers of the server's API, as the dashboard reads them (mirror of src/). */

export type Catalog = Record<string, { group: string; label: string; unit: string; verified: boolean }>;

export interface Health {
  ok: boolean;
  clockSynced: boolean;
  busDown: boolean;
  lastSuccessAgeSec: number | null;
  lastFlushError: string | null;
}

export interface Now {
  health: Health;
  process: { ts: number | null; values: Record<string, number | null> } | null;
  parameters: Record<string, number>;
  counters: Record<string, number | null> | null;
}

/** `GET /api/today` (src/report/today.ts). */
export interface Today {
  since: number;
  now: number;
  hours: number;
  coverage: number;
  compressorKwh: number | null;
  electricKwh: number | null;
  model: { fixedKw: number; perCompressorKwh: number; days: number; kind: 'fixed' | 'fitted' } | null;
  yieldKwh: number | null;
  yieldTs: number | null;
  forecastKwh: number | null;
}

/** `GET /api/summary` (src/report/period.ts). */
export interface PeriodSummary {
  hours: number;
  coverage: number;
  counter: { kwh: number | null; days: number; withValue: number; powerCuts: number; first: string | null; last: string | null };
  yieldKwh: number | null;
  yieldSource: 'display' | 'power' | 'mixed' | null;
  compressorKwh: number | null;
  electricKwh: number | null;
  model: { fixedKw: number; perCompressorKwh: number; days: number } | null;
  cop: number | null;
  runningSec: number | null;
  runningShare: number | null;
  cycles: { count: number; completeCount: number; avgSec: number | null; minSec: number | null; short: number };
  meanFlowRunning: number | null;
  meanOutdoor: number | null;
  meanOutdoorSource: 'weather' | 'sensor' | null;
  degreeDays: number | null;
}

export interface Series {
  ts: number[];
  values: Record<string, (number | null)[]>;
  resolution: 'raw' | 'hour';
}

export interface StoredEvent {
  id: number;
  kind: string;
  ts: number;
  tsEnd: number | null;
  data: Record<string, unknown> | null;
}

export interface DailyReport {
  meanOutdoor: number | null;
  degreeDays: number | null;
  electricKwh: number | null;
  thermalKwh: number | null;
  cop: number | null;
  kwhPerDegreeDay: number | null;
  /** Controller counter on the calendar day before the report date; missing before 17 Nov 2026. */
  counterDay?: { date: string; kwh: number | null; powerCut?: boolean; meanOutdoor: number | null; degreeDays: number | null; kwhPerDegreeDay: number | null; compressorKwh: number | null } | null;
  cycles: { count: number; avgSec: number | null; minSec: number | null };
}

/** Energy (kWh) or cost (euro) of each part of the house (src/analytics/house.ts). */
export interface HouseParts {
  heating: number;
  hotWater: number;
  radiator: number;
  cars: Record<string, number>;
  rest: number;
}

/** `GET /api/energy` (src/web/energy.ts): the house in bars and its totals, summed by the server. */
export interface EnergyAnswer {
  status: {
    authorized: boolean;
    lastUpdate: number | null;
    lastError: string | null;
    callsThisMonth: number;
    monthlyCalls: number;
    /** The grid meter's correction (SOLAREDGE_GRID_*): import and export are already corrected. */
    gridCorrection: { scale: number; offsetWh: number; until?: number } | null;
  };
  /** Cars whose charging is recognised, in their order (EV_CARS); empty = none. */
  cars: string[];
  bucket: 'quarter' | 'hour' | 'day' | 'month';
  /** End of the last quarter with a complete balance (SolarEdge is late); null without any. */
  until: number | null;
  /** The water heater's plug is read. */
  waterHeater: boolean;
  /** The electric radiator's Shelly is read. */
  radiator: boolean;
  bars: {
    ts: number;
    quarters: number;
    pvQuarters: number;
    houseKwh: number;
    pvKwh: number;
    importKwh: number;
    exportKwh: number;
    chargeKwh: number;
    dischargeKwh: number;
    soe: number | null;
    kwh: HouseParts;
    eur: HouseParts | null;
  }[];
  totals: {
    complete: number;
    houseKwh: number;
    pvKwh: number;
    importKwh: number;
    exportKwh: number;
    chargeKwh: number;
    dischargeKwh: number;
    heatPump: { kwh: number; houseKwh: number } | null;
    waterHeater: { kwh: number; houseKwh: number; quarters: number } | null;
    cars: Record<string, { kwh: number; sessions: number; uncertainKwh: number }>;
    lastSoe: number | null;
    /** Grid energy (kWh) of each part. */
    grid: HouseParts;
    eur: HouseParts | null;
  };
  /** The period's electricity bill when the server has a tariff (TARIFF_*); null = none. */
  cost: import('../cost').PeriodCost | null;
}

/** `GET /api/charging`: the charging sessions of the span, most recent first. */
export interface ChargingAnswer {
  cars: string[];
  sessions: { car: string; certainty: string; start: number; end: number; kwh: number; eur: number | null }[];
}

/** The house over a part of a day (src/web/overview.ts). */
export interface HouseDay {
  quarters: number;
  houseKwh: number;
  pvKwh: number;
  importKwh: number;
  exportKwh: number;
  carsKwh: number;
  eur: number | null;
}

/** `GET /api/overview` (src/web/overview.ts): the Panoramica in one answer. */
export interface OverviewAnswer {
  now: number;
  /** Local midnight of today. */
  today: number;
  health: Health;
  problems: import('../overview-view').Problem[];
  process: Now['process'];
  heatPump: { today: Today; yesterday: { electricKwh: number | null; compressorKwh: number | null; coverage: number } };
  dhw: { powerW: number | null; lastReadingTs: number | null; todayKwh: number; yesterdayKwh: number } | null;
  /** The electric radiator; `on` is the Shelly's relay; yesterdayKwh is null on a day without readings. */
  radiator: { powerW: number | null; on: boolean | null; lastReadingTs: number | null; todayKwh: number; yesterdayKwh: number | null } | null;
  cars: string[];
  waterHeater: boolean;
  /** SolarEdge (about 2 hours late): today up to `until`, yesterday up to the same time; null = not configured. */
  house: {
    until: number | null;
    today: HouseDay | null;
    yesterday: HouseDay | null;
  } | null;
  last24h: { bars: EnergyAnswer['bars'] } | null;
  offers: {
    at: number;
    currentEur: number;
    compared: number;
    best: { name: string; site: string; eur: number; diff: number; pct: number; withdrawalCharges: boolean } | null;
  } | null;
  events: StoredEvent[];
}

/** `GET /api/cycles` (src/web/cycles.ts): the compressor cycles of a span, newest first. */
export interface CyclesAnswer {
  /** All the cycles that start in the span; `cycles` lists the newest ones only. */
  total: number;
  /** Shorter than this is a short cycle (the anomaly threshold). */
  shortSec: number;
  cycles: {
    start: number;
    end: number;
    durationSec: number;
    kwh: number | null;
    meanFlow: number | null;
    meanOutdoor: number | null;
    steadyKw: number | null;
    lowRegime: boolean | null;
    offBeforeSec: number | null;
  }[];
}
