import { HOME_TIME_ZONE, localDate, localToUtc } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import { transaction, type Db } from '../store/db.ts';
import type { Schedule, Step, Tariff } from './tariff.ts';
import { readXlsx, type Sheet } from './xlsx.ts';

/**
 * The regulated charges of domestic electricity on the free market, as ARERA publishes them month by
 * month (one sheet per month of the year, a few days after the month ends): dispatching (CDISPD),
 * transport and meter (σ1, σ2, σ3, UC3, UC6), system charges (ASOS, ARIM), for residents and not.
 * They replace the same charges of the tariff's settings from the first month published.
 */

export const ARERA_URL = 'https://www.arera.it/fileadmin/area_operatori/prezzi_e_tariffe';
export const areraFileUrl = (year: number, base = ARERA_URL) => `${base}/Corrispettivi_libero_elettrico_domestico_${year}.xlsx`;

export interface RegulatedValues {
  dispatchEurKwh: number;
  /** Transport: σ3 + UC3 + UC6 per kWh, σ1 per year, σ2 + UC6 per kW and year. */
  networkEurKwh: number;
  networkEurYear: number;
  networkEurKwYear: number;
  /** ASOS + ARIM, per kWh and (non-residents) per year. */
  systemEurKwh: number;
  systemEurYear: number;
}

export interface RegulatedMonth {
  /** YYYY-MM */
  month: string;
  resident: RegulatedValues;
  nonResident: RegulatedValues;
}

const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const NETWORK = ['σ1', 'σ2', 'σ3', 'uc3', 'uc6'];
const SYSTEM = ['asos', 'arim'];

const columnOf = (ref: string) => /^[A-Z]+/.exec(ref)![0];
const rowOf = (ref: string) => Number(/\d+$/.exec(ref)![0]);

/** The month of a sheet, from its name or its title ("Novembre 2026"); null when it has none. */
function sheetMonth(sheet: Sheet): string | null {
  for (const text of [sheet.name, sheet.cells.get('B2') ?? '']) {
    const m = /([a-zà]+)\s+(\d{4})/i.exec(text);
    const index = m ? MONTHS.indexOf(m[1]!.toLowerCase()) : -1;
    if (m && index >= 0) return `${m[2]}-${String(index + 1).padStart(2, '0')}`;
  }
  return null;
}

/**
 * The values of one block of a sheet (residents or not), found by its labels: the block's title in
 * column B, then the row with the components' names, then the energy, fixed and power rows.
 */
function block(sheet: Sheet, title: RegExp, nextTitle: RegExp): RegulatedValues {
  const labels = [...sheet.cells].filter(([ref]) => columnOf(ref) === 'B');
  const start = labels.find(([, v]) => title.test(v));
  if (!start) throw new Error(`no block ${title}`);
  const first = rowOf(start[0]);
  const end = labels.map(([ref, v]) => (rowOf(ref) > first && nextTitle.test(v) ? rowOf(ref) : Infinity)).reduce((a, b) => Math.min(a, b), Infinity);
  const inBlock = [...sheet.cells].filter(([ref]) => rowOf(ref) > first && rowOf(ref) < end);
  const header = inBlock.find(([, v]) => /^dispacciamento$/i.test(v));
  if (!header) throw new Error('no header row');
  const names = new Map(inBlock.filter(([ref]) => rowOf(ref) === rowOf(header[0])).map(([ref, v]) => [columnOf(ref), v.toLowerCase().replace(/\s+/g, '')]));
  const row = (label: RegExp) => {
    const r = inBlock.find(([ref, v]) => columnOf(ref) === 'B' && label.test(v));
    if (!r) throw new Error(`no row ${label}`);
    const values = new Map<string, number>();
    for (const [ref, v] of inBlock) {
      const name = names.get(columnOf(ref));
      if (rowOf(ref) !== rowOf(r[0]) || !name) continue;
      const n = Number(v);
      values.set(name, Number.isFinite(n) ? n : 0); // "-" = none
    }
    return (keys: string[]) => keys.reduce((sum, k) => sum + (values.get(k) ?? 0), 0);
  };
  const energy = row(/^quota energia/i);
  const fixed = row(/^quota fissa/i);
  const power = row(/^quota potenza/i);
  const values: RegulatedValues = {
    dispatchEurKwh: energy(['dispacciamento']),
    networkEurKwh: energy(NETWORK),
    networkEurYear: fixed(NETWORK),
    networkEurKwYear: power(NETWORK),
    systemEurKwh: energy(SYSTEM),
    systemEurYear: fixed(SYSTEM),
  };
  if (!(values.dispatchEurKwh > 0 && values.networkEurKwh > 0 && values.systemEurKwh > 0)) throw new Error('missing values');
  return values;
}

/** The months of ARERA's yearly file; sheets that cannot be read are reported, not fatal. */
export function parseAreraFile(file: Buffer): { months: RegulatedMonth[]; errors: string[] } {
  const months: RegulatedMonth[] = [];
  const errors: string[] = [];
  for (const sheet of readXlsx(file)) {
    const month = sheetMonth(sheet);
    if (!month) continue;
    try {
      months.push({
        month,
        resident: block(sheet, /^abitazioni di residenz/i, /^abitazioni diverse/i),
        nonResident: block(sheet, /^abitazioni diverse/i, /^$/),
      });
    } catch (err) {
      errors.push(`${sheet.name}: ${(err as Error).message}`);
    }
  }
  return { months: months.sort((a, b) => a.month.localeCompare(b.month)), errors };
}

/** Stores the months (replacing earlier values: ARERA may correct them); returns those new or changed. */
export function storeRegulatedMonths(db: Db, months: readonly RegulatedMonth[], now: UnixSeconds): string[] {
  const read = db.prepare('SELECT data FROM regulated_charges WHERE month = ?');
  const write = db.prepare('INSERT OR REPLACE INTO regulated_charges (month, data, fetched) VALUES (?, ?, ?)');
  const changed: string[] = [];
  transaction(db, () => {
    for (const m of months) {
      const data = JSON.stringify({ resident: m.resident, nonResident: m.nonResident });
      const before = (read.get(m.month) as { data: string } | undefined)?.data;
      if (before === data) continue;
      write.run(m.month, data, now);
      changed.push(m.month);
    }
  });
  return changed;
}

export function readRegulatedMonths(db: Db): RegulatedMonth[] {
  const rows = db.prepare('SELECT month, data FROM regulated_charges ORDER BY month').all() as { month: string; data: string }[];
  return rows.map((r) => ({ month: r.month, ...(JSON.parse(r.data) as Omit<RegulatedMonth, 'month'>) }));
}

/**
 * Downloads this year's file, and last year's in the first months (its last months come out then).
 * A file not published yet (404) is not an error.
 */
export async function fetchAreraMonths(now: UnixSeconds, fetchFn: typeof fetch = fetch, base = ARERA_URL): Promise<{ months: RegulatedMonth[]; errors: string[] }> {
  const [year, month] = localDate(now).split('-').map(Number) as [number, number];
  const years = month <= 3 ? [year - 1, year] : [year];
  const months: RegulatedMonth[] = [];
  const errors: string[] = [];
  for (const y of years) {
    const response = await fetchFn(areraFileUrl(y, base), { headers: { 'user-agent': 'home-energy-monitor' }, signal: AbortSignal.timeout(60_000) });
    if (response.status === 404) continue;
    if (!response.ok) throw new Error(`ARERA ${y}: HTTP ${response.status}`);
    const parsed = parseAreraFile(Buffer.from(await response.arrayBuffer()));
    months.push(...parsed.months);
    errors.push(...parsed.errors);
  }
  return { months, errors };
}

const monthStart = (month: string): UnixSeconds => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return localToUtc(y, m, 1, 0, HOME_TIME_ZONE);
};

/**
 * The tariff with its regulated charges taken from ARERA's months: from the first month published
 * on, the settings' values give way; a month not published yet keeps the latest one.
 */
export function applyRegulated(base: Tariff, months: readonly RegulatedMonth[], resident: boolean): Tariff {
  if (months.length === 0) return base;
  const sorted = [...months].sort((a, b) => a.month.localeCompare(b.month));
  const first = monthStart(sorted[0]!.month);
  const merge = (settings: Schedule, pick: (v: RegulatedValues) => number): Schedule => [
    ...settings.filter((s) => s.from < first),
    ...sorted.map((m): Step => {
      const v = pick(resident ? m.resident : m.nonResident);
      return { from: monthStart(m.month), values: [v, v, v] };
    }),
  ];
  return {
    ...base,
    kwh: {
      ...base.kwh,
      dispatch: merge(base.kwh.dispatch, (v) => v.dispatchEurKwh),
      network: merge(base.kwh.network, (v) => v.networkEurKwh),
      system: merge(base.kwh.system, (v) => v.systemEurKwh),
    },
    year: {
      ...base.year,
      networkFixed: merge(base.year.networkFixed, (v) => v.networkEurYear),
      systemFixed: merge(base.year.systemFixed, (v) => v.systemEurYear),
    },
    powerEurPerKwYear: merge(base.powerEurPerKwYear, (v) => v.networkEurKwYear),
  };
}

/** The tariff in use: the settings, with ARERA's regulated charges when they are read. */
export interface TariffProvider {
  current(): Tariff;
  /** The latest month of ARERA's values in use (YYYY-MM); null when the settings' values are used. */
  regulatedUntil(): string | null;
}

export class TariffSource implements TariffProvider {
  private readonly db: Db;
  private readonly base: Tariff;
  private readonly resident: boolean;
  private readonly arera: boolean;
  private cached: { tariff: Tariff; until: string | null } | undefined;

  constructor(db: Db, base: Tariff, options: { resident: boolean; arera: boolean }) {
    this.db = db;
    this.base = base;
    this.resident = options.resident;
    this.arera = options.arera;
  }

  current(): Tariff {
    return this.load().tariff;
  }

  regulatedUntil(): string | null {
    return this.load().until;
  }

  /** New months were stored: read them again at the next use. */
  invalidate(): void {
    this.cached = undefined;
  }

  private load(): { tariff: Tariff; until: string | null } {
    if (!this.cached) {
      const months = this.arera ? readRegulatedMonths(this.db) : [];
      this.cached = { tariff: applyRegulated(this.base, months, this.resident), until: months.at(-1)?.month ?? null };
    }
    return this.cached;
  }
}
