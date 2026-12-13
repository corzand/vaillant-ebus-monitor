import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, tariffConfig } from '../../src/config.ts';
import { openDb } from '../../src/store/db.ts';
import { applyRegulated, areraFileUrl, fetchAreraMonths, parseAreraFile, readRegulatedMonths, storeRegulatedMonths, TariffSource } from '../../src/tariff/arera.ts';
import { importCost, valueAt } from '../../src/tariff/tariff.ts';
import { readXlsx, unzip } from '../../src/tariff/xlsx.ts';
import { makeXlsx, makeZip } from '../support/zip.ts';

const at = (iso: string) => Date.parse(iso) / 1000;

/** A month's sheet laid out like ARERA's file, with invented values (the dispatching charge varies by month). */
function sheet(name: string, dispatch: number): { name: string; cells: Record<string, string | number> } {
  const block = (top: number, title: string, systemFixed: number) => ({
    [`B${top}`]: title,
    [`C${top + 1}`]: 'Vendita di energia elettrica',
    [`C${top + 2}`]: 'dispacciamento', [`D${top + 2}`]: 'σ1', [`E${top + 2}`]: 'σ2', [`F${top + 2}`]: 'σ3', [`G${top + 2}`]: 'UC3', [`H${top + 2}`]: 'UC6', [`J${top + 2}`]: 'ASOS', [`K${top + 2}`]: 'ARIM',
    [`B${top + 4}`]: 'Quota energia (euro/kWh)', [`C${top + 4}`]: dispatch, [`D${top + 4}`]: '-', [`F${top + 4}`]: 0.01, [`G${top + 4}`]: 0.002, [`H${top + 4}`]: 0.0001, [`I${top + 4}`]: 0.0121, [`J${top + 4}`]: 0.03, [`K${top + 4}`]: 0.002, [`L${top + 4}`]: 0.032,
    [`B${top + 5}`]: 'Quota fissa (euro/anno)', [`D${top + 5}`]: 20, [`I${top + 5}`]: 20, [`J${top + 5}`]: systemFixed, [`L${top + 5}`]: systemFixed,
    [`B${top + 6}`]: 'Quota potenza (euro/kW/anno)', [`E${top + 6}`]: 22, [`H${top + 6}`]: 0.2, [`I${top + 6}`]: 22.2,
  });
  return {
    name,
    cells: {
      B2: name.replace(/^./, (c) => c.toUpperCase()),
      B4: 'CLIENTI DOMESTICI CON FORNITURA NEL MERCATO LIBERO',
      ...block(10, 'ABITAZIONI DI RESIDENZE ANAGRAFICHE', 0),
      ...block(20, 'ABITAZIONI DIVERSE DA RESIDENZE ANAGRAFICHE', 90),
    },
  };
}

const FILE = makeXlsx([sheet('novembre 2026', 0.015), sheet('ottobre 2026', 0.02), { name: 'note', cells: { A1: 'Fonte: ARERA' } }, { name: 'dicembre 2026', cells: { B2: 'Dicembre 2026' } }]);

describe('xlsx reader', () => {
  it('unzips stored and deflated entries', () => {
    for (const store of [false, true]) {
      const files = unzip(makeZip({ 'a.txt': 'ciao', 'dir/b.xml': '<x>è</x>'.repeat(50) }, store));
      assert.equal(files.get('a.txt')!.toString(), 'ciao');
      assert.equal(files.get('dir/b.xml')!.toString(), '<x>è</x>'.repeat(50));
    }
    assert.throws(() => unzip(Buffer.from('not a zip at all, not even close')), /end of central directory/);
  });

  it('reads the sheets, their names and their cells', () => {
    const sheets = readXlsx(makeXlsx([{ name: 'uno', cells: { A1: 'testo & più', B2: 0.5 } }, { name: 'due', cells: { C3: 7 } }]));
    assert.deepEqual(sheets.map((s) => s.name), ['uno', 'due']);
    assert.equal(sheets[0]!.cells.get('A1'), 'testo & più');
    assert.equal(sheets[0]!.cells.get('B2'), '0.5');
    assert.equal(sheets[1]!.cells.get('C3'), '7');
  });
});

describe('ARERA regulated charges', () => {
  it('reads each month, for residents and not, from the labels of the sheet', () => {
    const { months, errors } = parseAreraFile(FILE);
    assert.deepEqual(months.map((m) => m.month), ['2026-10', '2026-11']);
    assert.deepEqual(errors, ['dicembre 2026: no block /^abitazioni di residenz/i']);
    const nov = months[1]!;
    assert.equal(nov.resident.dispatchEurKwh, 0.015);
    assert.ok(Math.abs(nov.resident.networkEurKwh - 0.0121) < 1e-12);
    assert.equal(nov.resident.networkEurYear, 20);
    assert.ok(Math.abs(nov.resident.networkEurKwYear - 22.2) < 1e-12);
    assert.equal(nov.resident.systemEurKwh, 0.032);
    assert.equal(nov.resident.systemEurYear, 0);
    assert.equal(nov.nonResident.systemEurYear, 90);
  });

  it('stores the months and says which are new or corrected', () => {
    const db = openDb(':memory:');
    const { months } = parseAreraFile(FILE);
    assert.deepEqual(storeRegulatedMonths(db, months, 1), ['2026-10', '2026-11']);
    assert.deepEqual(storeRegulatedMonths(db, months, 2), []);
    const corrected = { ...months[1]!, resident: { ...months[1]!.resident, dispatchEurKwh: 0.016 } };
    assert.deepEqual(storeRegulatedMonths(db, [corrected], 3), ['2026-11']);
    assert.equal(readRegulatedMonths(db)[1]!.resident.dispatchEurKwh, 0.016);
  });

  it('replaces the settings\' regulated charges from the first month published, and keeps the latest after', () => {
    const base = tariffConfig({
      TARIFF_ENERGY_EUR_KWH: '2026-01-01:0.10',
      TARIFF_DISPATCH_EUR_KWH: '2026-01-01:0.03',
      TARIFF_NETWORK_EUR_KWH: '2026-01-01:0.01',
      TARIFF_SYSTEM_EUR_KWH: '2026-01-01:0.04',
      TARIFF_NETWORK_EUR_YEAR: '2026-01-01:21',
      TARIFF_NETWORK_EUR_KW_YEAR: '2026-01-01:21',
      TARIFF_POWER_KW: '3',
      TARIFF_EXCISE_EUR_KWH: '0.02',
      TARIFF_VAT: '0',
    })!;
    const { months } = parseAreraFile(FILE);
    const t = applyRegulated(base, months, true);
    const sept = at('2026-09-15T12:00:00+02:00');
    const oct = at('2026-10-15T12:00:00+02:00');
    const jan = at('2027-01-15T12:00:00+01:00');
    assert.equal(valueAt(t.kwh.dispatch, sept), 0.03, 'before ARERA\'s first month: the settings');
    assert.equal(valueAt(t.kwh.dispatch, oct), 0.02);
    assert.equal(valueAt(t.kwh.dispatch, jan), 0.015, 'a month not published yet: the latest');
    assert.equal(valueAt(t.kwh.system, oct), 0.032);
    assert.equal(valueAt(t.year.networkFixed, oct), 20);
    assert.ok(Math.abs(valueAt(t.powerEurPerKwYear, oct)! - 22.2) < 1e-12);
    assert.equal(valueAt(t.kwh.excise, oct), 0.02, 'excise and VAT stay with the settings');
    assert.equal(valueAt(t.kwh.energy, oct), 0.1, 'and so does the supplier\'s price');
    const cost = importCost(t, at('2026-11-10T10:00:00+01:00'), 1)!;
    assert.ok(Math.abs(cost.eur - (0.1 + 0.015 + 0.0121 + 0.032 + 0.02)) < 1e-12);
    assert.equal(valueAt(applyRegulated(base, months, false).year.systemFixed, oct), 90, 'non-residents');
    assert.equal(applyRegulated(base, [], true), base);
  });

  it('serves the tariff in use, read again when new months arrive', () => {
    const db = openDb(':memory:');
    const base = tariffConfig({ TARIFF_ENERGY_EUR_KWH: '0.10', TARIFF_DISPATCH_EUR_KWH: '0.03' })!;
    const source = new TariffSource(db, base, { resident: true, arera: true });
    assert.equal(source.regulatedUntil(), null);
    assert.equal(valueAt(source.current().kwh.dispatch, at('2026-11-10T10:00:00+01:00')), 0.03);
    storeRegulatedMonths(db, parseAreraFile(FILE).months, 1);
    assert.equal(source.regulatedUntil(), null, 'cached until invalidated');
    source.invalidate();
    assert.equal(source.regulatedUntil(), '2026-11');
    assert.equal(valueAt(source.current().kwh.dispatch, at('2026-11-10T10:00:00+01:00')), 0.015);
    const off = new TariffSource(db, base, { resident: true, arera: false });
    assert.equal(off.regulatedUntil(), null, 'TARIFF_REGULATED unset: the settings only');
  });

  it('downloads this year\'s file, and last year\'s in the first months', async () => {
    const asked: string[] = [];
    const fetchFn = (async (url: string) => {
      asked.push(url);
      return url.includes('2027') ? new Response('', { status: 404 }) : new Response(new Uint8Array(FILE));
    }) as unknown as typeof fetch;
    const january = await fetchAreraMonths(at('2027-01-20T06:20:00+01:00'), fetchFn, 'https://x');
    assert.deepEqual(asked, [areraFileUrl(2026, 'https://x'), areraFileUrl(2027, 'https://x')]);
    assert.deepEqual(january.months.map((m) => m.month), ['2026-10', '2026-11'], 'the new year\'s file not out yet');
    asked.length = 0;
    await fetchAreraMonths(at('2026-12-13T06:20:00+01:00'), fetchFn, 'https://x');
    assert.deepEqual(asked, ['https://x/Corrispettivi_libero_elettrico_domestico_2026.xlsx']);
    await assert.rejects(fetchAreraMonths(at('2026-12-13T06:20:00+01:00'), (async () => new Response('', { status: 503 })) as unknown as typeof fetch), /HTTP 503/);
  });

  it('is switched on by TARIFF_REGULATED=arera, with TARIFF_RESIDENT', () => {
    const tariff = { TARIFF_ENERGY_EUR_KWH: '0.1' };
    assert.equal(loadConfig(tariff).regulatedFromArera, undefined);
    assert.equal(loadConfig({ ...tariff, TARIFF_REGULATED: 'settings' }).regulatedFromArera, undefined);
    assert.deepEqual(loadConfig({ ...tariff, TARIFF_REGULATED: 'arera' }).regulatedFromArera, { url: 'https://www.arera.it/fileadmin/area_operatori/prezzi_e_tariffe' });
    assert.throws(() => loadConfig({ ...tariff, TARIFF_REGULATED: 'terna' }), /arera or settings/);
    assert.throws(() => loadConfig({ TARIFF_REGULATED: 'arera' }), /needs the TARIFF_ settings/);
    assert.equal(loadConfig(tariff).resident, true);
    assert.equal(loadConfig({ ...tariff, TARIFF_RESIDENT: 'no' }).resident, false);
    assert.throws(() => loadConfig({ TARIFF_RESIDENT: 'forse' }), /yes or no/);
  });
});
