import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tariffConfig } from '../../src/config.ts';
import { allInPrice, fixedCost, importCost, parseSchedule, periodCost, valueAt, type Tariff } from '../../src/tariff/tariff.ts';

const at = (iso: string) => Date.parse(iso) / 1000;
const close = (actual: number | null | undefined, expected: number, eps = 1e-9) =>
  assert.ok(actual !== null && actual !== undefined && Math.abs(actual - expected) < eps, `${actual} ≠ ${expected}`);
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);

/** An invented tariff with round prices (not a real offer). */
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  TARIFF_ENERGY_EUR_KWH: '2026-01-01:0.10',
  TARIFF_DISPATCH_EUR_KWH: '0.02',
  TARIFF_NETWORK_EUR_KWH: '0.01',
  TARIFF_SYSTEM_EUR_KWH: '0.03',
  TARIFF_SUPPLY_EUR_YEAR: '60',
  TARIFF_NETWORK_EUR_YEAR: '20',
  TARIFF_NETWORK_EUR_KW_YEAR: '20',
  TARIFF_POWER_KW: '3',
  TARIFF_VAT: '0',
  ...extra,
});
const tariff = (extra: Record<string, string> = {}): Tariff => tariffConfig(env(extra))!;

describe('tariff schedules', () => {
  it('reads values, dates and bands', () => {
    const s = parseSchedule('X', '0.2, 2026-04-01:0.1/0.2/0.3', { bands: true });
    assert.equal(s.length, 2);
    assert.equal(s[0]!.from, -Infinity);
    assert.equal(s[1]!.from, at('2026-04-01T00:00:00+02:00'), 'local midnight, summer time');
    assert.deepEqual(s[1]!.values, [0.1, 0.2, 0.3]);
    assert.equal(valueAt(s, at('2026-03-31T23:59:00+02:00'), 'F2'), 0.2);
    assert.equal(valueAt(s, at('2026-04-01T00:00:00+02:00'), 'F2'), 0.2);
    assert.equal(valueAt(s, at('2026-04-01T00:00:00+02:00'), 'F3'), 0.3);
    assert.equal(valueAt(parseSchedule('X', '2026-04-01:1'), at('2026-03-31T12:00:00+02:00')), null, 'not yet');
    assert.equal(valueAt([], 0), 0, 'an unset charge is zero');
  });

  it('refuses what it cannot read', () => {
    assert.throws(() => parseSchedule('X', 'abc'), /X: expected/);
    assert.throws(() => parseSchedule('X', '0.1/0.2/0.3'), /X: expected/, 'bands only where allowed');
    assert.throws(() => parseSchedule('X', '0.1/0.2', { bands: true }), /X: expected/);
    assert.throws(() => parseSchedule('X', '2026-02-30:1'), /no such date/);
    assert.throws(() => parseSchedule('X', '2026-04-01:1,2026-01-01:2'), /increasing order/);
    assert.throws(() => parseSchedule('X', '2026-04-01:1,2'), /increasing order/);
  });
});

describe('tariff settings', () => {
  it('is off without TARIFF_ settings and needs the energy price with any of them', () => {
    assert.equal(tariffConfig({}), undefined);
    assert.throws(() => tariffConfig({ TARIFF_EXPORT_EUR_KWH: '0.1' }), /TARIFF_ENERGY_EUR_KWH is required/);
  });

  it('starts at the energy price and wants every charge from there', () => {
    const t = tariff();
    assert.equal(t.start, at('2026-01-01T00:00:00+01:00'));
    assert.throws(() => tariffConfig(env({ TARIFF_SYSTEM_EUR_KWH: '2026-02-01:0.03' })), /TARIFF_SYSTEM_EUR_KWH starts after TARIFF_ENERGY_EUR_KWH: give it a value from 2026-01-01/);
    assert.ok(tariffConfig(env({ TARIFF_SYSTEM_EUR_KWH: '2025-10-01:0.02,2026-04-01:0.03' })), 'starting earlier is fine');
  });

  it('checks power, VAT and the energy price', () => {
    assert.throws(() => tariffConfig(env({ TARIFF_POWER_KW: '' })), /needs TARIFF_POWER_KW/);
    assert.throws(() => tariffConfig(env({ TARIFF_POWER_KW: '0' })), /must be positive/);
    assert.throws(() => tariffConfig(env({ TARIFF_VAT: '10' })), /rate between 0 and 1/);
    assert.throws(() => tariffConfig(env({ TARIFF_ENERGY_EUR_KWH: '-0.1' })), /cannot be negative/);
    assert.throws(() => tariffConfig(env({ TARIFF_SUPPLY_EUR_YEAR: '1/2/3' })), /TARIFF_SUPPLY_EUR_YEAR: expected/);
    const { TARIFF_VAT: _vat, ...withoutVat } = env();
    assert.equal(valueAt(tariffConfig(withoutVat)!.vat, 0), 0.1, 'homes pay 10% VAT');
  });
});

describe('tariff cost', () => {
  it('prices a quarter of import, VAT on every charge', () => {
    const t = tariff({ TARIFF_EXCISE_EUR_KWH: '0.0227', TARIFF_VAT: '0.10' });
    const cost = importCost(t, at('2026-12-09T10:00:00+01:00'), 2)!;
    assert.equal(cost.band, 'F1');
    close(cost.items.energy, 0.2);
    close(cost.items.excise, 0.0454);
    close(cost.items.vat, 2 * 0.1827 * 0.1);
    close(cost.eur, 2 * 0.1827 * 1.1);
    close(allInPrice(t, at('2026-12-09T10:00:00+01:00'), 'F3'), 0.1827 * 1.1);
    assert.equal(importCost(t, at('2025-12-31T23:45:00+01:00'), 2), null, 'before the tariff');
  });

  it('uses the price of the band, and of the date', () => {
    const t = tariff({ TARIFF_ENERGY_EUR_KWH: '2026-01-01:0.30/0.20/0.10,2026-06-01:0.50' });
    close(importCost(t, at('2026-12-09T10:00:00+01:00'), 1)?.items.energy, 0.5);
    close(importCost(t, at('2026-05-13T10:00:00+02:00'), 1)?.items.energy, 0.3, 1e-12);
    close(importCost(t, at('2026-05-13T20:00:00+02:00'), 1)?.items.energy, 0.2, 1e-12);
    close(importCost(t, at('2026-05-17T10:00:00+02:00'), 1)?.items.energy, 0.1, 1e-12);
  });

  it('charges a twelfth of the fixed charges a month, spread over its days', () => {
    const t = tariff();
    const yearly = 60 + 20 + 20 * 3;
    close(sum(fixedCost(t, at('2026-01-01T00:00:00+01:00'), at('2027-01-01T00:00:00+01:00'))), yearly, 1e-9);
    close(sum(fixedCost(t, at('2026-02-01T00:00:00+01:00'), at('2026-03-01T00:00:00+01:00'))), yearly / 12, 1e-12);
    close(sum(fixedCost(t, at('2026-04-01T00:00:00+02:00'), at('2026-05-01T00:00:00+02:00'))), yearly / 12, 1e-12);
    // The day of the spring change lasts 23 hours and is still a whole day; half of the 25-hour autumn one is 12.5 hours.
    close(sum(fixedCost(t, at('2026-03-29T00:00:00+01:00'), at('2026-03-30T00:00:00+02:00'))), yearly / 12 / 31, 1e-12);
    close(sum(fixedCost(t, at('2026-10-25T00:00:00+02:00'), at('2026-10-25T11:30:00+01:00'))), yearly / 12 / 31 / 2, 1e-12);
    assert.equal(sum(fixedCost(t, at('2025-06-01T00:00:00+02:00'), at('2026-01-01T00:00:00+01:00'))), 0, 'before the tariff');
    const vat = fixedCost(tariff({ TARIFF_VAT: '0.10' }), at('2026-01-01T00:00:00+01:00'), at('2027-01-01T00:00:00+01:00'));
    close(vat.vat, yearly * 0.1, 1e-9);
  });

  it('adds up a year like a supplier\'s comparison sheet: fixed charges plus the price per kWh', () => {
    // 2700 kWh in 2026 with 3 kW: 2700 × (0.10 + 0.02 + 0.01 + 0.03) + 60 + 20 + 20 × 3, no taxes.
    const t = tariff();
    const from = at('2026-01-01T00:00:00+01:00');
    const to = at('2027-01-01T00:00:00+01:00');
    const quarters = [];
    for (let ts = from; ts < to; ts += 900) quarters.push({ ts, importWh: 0, exportWh: 0 });
    const perQuarter = (2700 * 1000) / quarters.length;
    for (const q of quarters) q.importWh = perQuarter;
    const { summary } = periodCost(t, quarters, from, to);
    close(summary.importKwh, 2700, 1e-6);
    close(summary.totalEur, 572, 1e-6);
    close(summary.variableEur, 432, 1e-6);
    close(summary.fixedEur, 140, 1e-6);
    close(summary.bands.F1.kwh + summary.bands.F2.kwh + summary.bands.F3.kwh, 2700, 1e-6);
    assert.ok(summary.bands.F3.kwh > summary.bands.F1.kwh, 'nights, Sundays and holidays are more hours than weekday days');
  });

  it('costs each quarter of a period up to the last one read, and values the export', () => {
    const t = tariff({ TARIFF_VAT: '0.10', TARIFF_EXPORT_EUR_KWH: '0.08' });
    const q0 = at('2026-12-09T10:00:00+01:00');
    const rows = [
      { ts: q0, importWh: 500, exportWh: 0 },
      { ts: q0 + 900, importWh: null, exportWh: null },
      { ts: q0 + 1800, importWh: 0, exportWh: 1000 },
      { ts: q0 + 2700, importWh: null, exportWh: null },
    ];
    const from = at('2026-12-09T00:00:00+01:00');
    const { perQuarter, summary } = periodCost(t, rows, from, from + 86_400);
    close(perQuarter[0], 0.5 * 0.16 * 1.1);
    assert.equal(perQuarter[1], null);
    assert.equal(perQuarter[2], 0);
    assert.equal(perQuarter[3], null);
    assert.equal(summary.from, from);
    assert.equal(summary.to, q0 + 2700, 'up to the end of the last quarter with grid data');
    close(summary.fixedEur, (140 / 12 / 31) * 1.1 * ((q0 + 2700 - from) / 86_400), 1e-12);
    close(summary.totalEur, summary.variableEur + summary.fixedEur);
    close(sum(summary.items), summary.totalEur, 1e-12);
    close(summary.exportEur, 0.08);
    assert.equal(summary.last?.ts, q0 + 1800);
    assert.equal(summary.last?.band, 'F1');
    close(summary.rates?.eurPerKwh.F1, 0.16 * 1.1);
    close(summary.rates?.fixedEurPerDay, (140 / 12 / 31) * 1.1, 1e-12);
    close(summary.rates?.exportEurPerKwh?.F2, 0.08);
  });

  it('starts at the tariff, and has nothing to say before it', () => {
    const t = tariff();
    const before = at('2025-12-31T10:00:00+01:00');
    const { perQuarter, summary } = periodCost(t, [{ ts: before, importWh: 500, exportWh: 0 }], before - 3600, before + 3600);
    assert.deepEqual(perQuarter, [null]);
    assert.equal(summary.last, null);
    assert.equal(summary.totalEur, 0);
    assert.equal(summary.exportEur, null, 'export not valued');
    assert.equal(summary.tariffFrom, t.start);

    const first = at('2026-01-01T00:00:00+01:00');
    const across = periodCost(t, [{ ts: before, importWh: 500, exportWh: 0 }, { ts: first, importWh: 500, exportWh: 0 }], before, first + 900);
    assert.equal(across.summary.from, first, 'fixed charges from the tariff on');
    close(across.summary.fixedEur, 140 / 12 / 31 / 96, 1e-12);
  });
});
