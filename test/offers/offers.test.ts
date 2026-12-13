import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { offersConfig } from '../../src/config.ts';
import { exclusion, offerCost, readOffer, regulatedParams, type Household } from '../../src/offers/offers.ts';
import { fetchPortal, parseParams, portalUrls } from '../../src/offers/portal.ts';
import { formatOffersMail, rankOffers } from '../../src/offers/scan.ts';
import { parseXml } from '../../src/offers/xml.ts';

const close = (actual: number | undefined, expected: number, eps = 1e-9) => assert.ok(actual !== undefined && Math.abs(actual - expected) < eps, `${actual} ≠ ${expected}`);
const NOW = Date.parse('2026-12-18T07:30:00+01:00') / 1000;

/** Invented regulated values with round numbers (not the real ones). */
const PARAMS = new Map(Object.entries({
  cdispd: 0.02, dispbt_d: 1, pcv_c: 40, sigma1: 20, sigma2: 20, uc6s_d: 0, sigma3: 0.01, uc3: 0, uc6p_d: 0,
  asos_dr: 0.03, arim_dr: 0, asos_dnr_v: 0.03, arim_dnr_v: 0, asos_dnr_f: 0, arim_dnr_f: 0,
  acc_c_r_h: 0.02, acc_c_r_l: 0.02, acc_c_nr: 0.02, iva_c: 0.1,
}));
const HOME: Household = { kwh: { F1: 1000, F2: 1000, F3: 2000 }, powerKw: 6, resident: true, zone: { region: '08', province: '037', municipality: '037006' } };
// Regulated part of the yearly bill for HOME: 20 + 20 × 6 + (0.01 + 0.03 + 0.02) × 4000.
const REGULATED = 380;
const START = { year: 2027, month: 2 };

const price = (p: number, band?: string, extra = '') => `<IntervalloPrezzi>${band ? `<FASCIA_COMPONENTE>${band}</FASCIA_COMPONENTE>` : ''}${extra}<PREZZO>${p}</PREZZO><UNITA_MISURA>03</UNITA_MISURA></IntervalloPrezzi>`;
const yearly = (p: number) => `<ComponenteImpresa><NOME>Commercializzazione</NOME><TIPOLOGIA>01</TIPOLOGIA><MACROAREA>01</MACROAREA><IntervalloPrezzi><PREZZO>${p}</PREZZO><UNITA_MISURA>01</UNITA_MISURA></IntervalloPrezzi></ComponenteImpresa>`;
const energy = (intervals: string, macroarea = '04') => `<ComponenteImpresa><NOME>Energia</NOME><TIPOLOGIA>01</TIPOLOGIA><MACROAREA>${macroarea}</MACROAREA>${intervals}</ComponenteImpresa>`;
const discount = (name: string, condition: string, eurYear: number) =>
  `<Sconto><NOME>${name}</NOME><IVA_SCONTO>01</IVA_SCONTO><Condizione><CONDIZIONE_APPLICAZIONE>${condition}</CONDIZIONE_APPLICAZIONE></Condizione><PrezziSconto><TIPOLOGIA>01</TIPOLOGIA><UNITA_MISURA>01</UNITA_MISURA><PREZZO>${eurYear}</PREZZO></PrezziSconto></Sconto>`;

function offer(o: { name: string; vat?: string; type?: string; bands?: string; body: string; detail?: string; extra?: string }): string {
  return `<offerta><IdentificativiOfferta><PIVA_UTENTE>${o.vat ?? '1'}</PIVA_UTENTE><COD_OFFERTA>${o.name}-${o.vat ?? '1'}</COD_OFFERTA></IdentificativiOfferta>
    <DettaglioOfferta><TIPO_MERCATO>01</TIPO_MERCATO><OFFERTA_SINGOLA>SI</OFFERTA_SINGOLA><TIPO_CLIENTE>01</TIPO_CLIENTE><TIPO_OFFERTA>${o.type ?? '01'}</TIPO_OFFERTA>
      <TIPOLOGIA_ATT_CONTR>99</TIPOLOGIA_ATT_CONTR><NOME_OFFERTA>${o.name}</NOME_OFFERTA><DESCRIZIONE>-</DESCRIZIONE><DURATA>12</DURATA>${o.detail ?? ''}
      <ModalitaAttivazione><MODALITA>01</MODALITA></ModalitaAttivazione><Contatti><TELEFONO>0</TELEFONO><URL_SITO_VENDITORE>https://example.it/</URL_SITO_VENDITORE><URL_OFFERTA>https://example.it/${o.name}</URL_OFFERTA></Contatti></DettaglioOfferta>
    <ValiditaOfferta><DATA_INIZIO>01/12/2026_00:00:00</DATA_INIZIO><DATA_FINE>31/12/2026_23:59:59</DATA_FINE></ValiditaOfferta>
    <MetodoPagamento><MODALITA_PAGAMENTO>01</MODALITA_PAGAMENTO></MetodoPagamento>
    <TipoPrezzo><TIPOLOGIA_FASCE>${o.bands ?? '01'}</TIPOLOGIA_FASCE></TipoPrezzo>
    <Dispacciamento><TIPO_DISPACCIAMENTO>14</TIPO_DISPACCIAMENTO><NOME>CdispD</NOME></Dispacciamento>
    ${o.body}${o.extra ?? ''}
    <CondizioniContrattuali><TIPOLOGIA_CONDIZIONE>99</TIPOLOGIA_CONDIZIONE><DESCRIZIONE>Riservata ai clienti domestici</DESCRIZIONE><LIMITANTE>01</LIMITANTE></CondizioniContrattuali></offerta>`;
}

const SINGLE = offer({ name: 'Mono', body: energy(price(0.15, '01')) + yearly(60) });
const BANDED = offer({
  name: 'Fasce',
  vat: '2',
  bands: '03',
  body: energy(price(0.2, '01') + price(0.15, '02') + price(0.1, '03'), '06'),
  extra: `<ComponentiRegolate><CODICE>01</CODICE></ComponentiRegolate>${discount('Benvenuto', '00', 50)}${discount('Bolletta web', '01', 12)}${discount('Con il gas', '99', 100)}`,
});
const withdrawal = (text: string) => `<CondizioniContrattuali><TIPOLOGIA_CONDIZIONE>05</TIPOLOGIA_CONDIZIONE><DESCRIZIONE>${text}</DESCRIZIONE><LIMITANTE>02</LIMITANTE></CondizioniContrattuali>`;
const TIERED = offer({
  name: 'Scaglioni',
  vat: '3',
  body: energy(price(0.1, '01', '<CONSUMO_DA>0</CONSUMO_DA><CONSUMO_A>3000</CONSUMO_A>') + price(0.2, '01', '<CONSUMO_DA>3001</CONSUMO_DA>') + price(0.2)),
  extra: withdrawal('Oneri di Recesso Anticipato'),
});
const PERIOD = offer({
  name: 'Primi mesi',
  vat: '4',
  body: energy(price(0.1, '01', '<PeriodoValidita><DURATA>6</DURATA></PeriodoValidita>') + price(0.2)),
  extra: withdrawal('Fino a 50 euro nel primo anno'),
});
const DOC = `<?xml version="1.0"?><ListaOfferteMercatoLibero>${[
  SINGLE,
  offer({ name: 'Mono', body: energy(price(0.16, '01')) + yearly(60) }), // an older version of the same offer
  BANDED,
  TIERED,
  PERIOD,
  offer({ name: 'Variabile', vat: '5', type: '02', body: energy(price(0.01, '01')) }),
  offer({ name: 'Altrove', vat: '6', body: energy(price(0.05, '01')), extra: '<ZoneOfferta><REGIONE>12</REGIONE></ZoneOfferta>' }),
  offer({ name: 'Seconde case', vat: '7', body: energy(price(0.05, '01')), detail: '<DOMESTICO_RESIDENTE>02</DOMESTICO_RESIDENTE>' }),
  offer({ name: 'Piccola', vat: '8', body: energy(price(0.05, '01')), extra: '<CaratteristicheOfferta><CONSUMO_MIN>0</CONSUMO_MIN><CONSUMO_MAX>3000</CONSUMO_MAX></CaratteristicheOfferta>' }),
  offer({ name: 'Nella provincia', vat: '9', body: energy(price(0.3, '01')), extra: '<ZoneOfferta><PROVINCIA>037</PROVINCIA></ZoneOfferta>' }),
].join('')}</ListaOfferteMercatoLibero>`;

const cost = (xml: string) => offerCost(readOffer(parseXml(xml)), HOME, regulatedParams(PARAMS, HOME), START)!;

describe('offers of the Portale Offerte', () => {
  it('prices a single-rate offer on the whole bill', () => {
    const c = cost(SINGLE);
    close(c.energy, 600);
    close(c.fixed, 60);
    close(c.dispatch, 80);
    close(c.regulated, REGULATED);
    close(c.total, (600 + 60 + 80 + REGULATED) * 1.1);
    assert.deepEqual(c.eurPerKwh, { F1: 0.15, F2: 0.15, F3: 0.15 });
  });

  it('prices each band, adds the PCV and counts only the discounts without a hard condition', () => {
    const c = cost(BANDED);
    close(c.energy, 1000 * 0.2 + 1000 * 0.15 + 2000 * 0.1, 1e-9);
    close(c.fixed, 40, 1e-9);
    close(c.discounts, 62, 1e-9);
    assert.deepEqual(c.discountNames, ['Benvenuto', 'Bolletta web']);
    close(c.total, (550 + 40 + 80 + REGULATED - 62) * 1.1, 1e-9);
  });

  it('charges consumption tiers progressively and first-year periods month by month', () => {
    close(cost(TIERED).energy, 3000 * 0.1 + 1000 * 0.2, 1e-9);
    close(cost(PERIOD).energy, 4000 * (0.1 * 6 + 0.2 * 6) / 12, 1e-9);
  });

  it('leaves out what does not apply to the household', () => {
    const offers = [...DOC.matchAll(/<offerta>[\s\S]*?<\/offerta>/g)].map((m) => readOffer(parseXml(m[0])));
    const reason = (name: string) => exclusion(offers.find((o) => o.name === name)!, HOME, NOW);
    assert.equal(reason('Mono'), null);
    assert.equal(reason('Variabile'), 'not_fixed');
    assert.equal(reason('Altrove'), 'zone');
    assert.equal(reason('Nella provincia'), null);
    assert.equal(reason('Seconde case'), 'residence');
    assert.equal(reason('Piccola'), 'consumption');
    assert.equal(exclusion(offers[0]!, HOME, Date.parse('2027-01-02T00:00:00+01:00') / 1000), 'not_valid_now');
  });

  it('ranks the offers against the current tariff, one per offer name, and writes the mail', () => {
    const current = { eurPerKwh: { F1: 0.1, F2: 0.1, F3: 0.1 }, fixedPerYear: 72 };
    const r = rankOffers(DOC, PARAMS, HOME, current, NOW, '2026-12-18');
    close(r.current.total, (400 + 72 + 80 + REGULATED) * 1.1, 1e-9);
    assert.deepEqual(r.best.map((o) => o.name), ['Scaglioni', 'Fasce', 'Primi mesi', 'Mono', 'Nella provincia']);
    assert.equal(r.counts.domestic, 10);
    assert.equal(r.counts.compared, 6, 'both versions of Mono were compared');
    assert.deepEqual(r.counts.excluded, { zone: 1, residence: 1, consumption: 1 });
    const first = r.best[0]!;
    close(first.diff, (500 + 80 + REGULATED) * 1.1 - r.current.total, 1e-9);
    close(first.pct, first.diff / r.current.total, 1e-12);
    const mail = formatOffersMail(r);
    assert.match(mail.subject, /^offerte luce: la migliore costa 31 € l'anno in più \(\+3,0%\)$/);
    assert.match(mail.text, /1\. Scaglioni \(example\.it\)\n {3}1056 € l'anno: \+31 € \(\+3,0%\)/);
    assert.match(mail.text, /2\. Fasce .*\n.*\n {3}energia F1 0,2000 €\/kWh, F2 0,1500 €\/kWh, F3 0,1000 €\/kWh, quota fissa 40 € l'anno/);
    assert.match(mail.text, /sconti contati \(62 €\): Benvenuto, Bolletta web/);
    assert.ok(!mail.text.includes('4. '), 'three offers only');
    assert.deepEqual(r.best.map((o) => o.withdrawalCharges), ['', null, 'Fino a 50 euro nel primo anno', null, null]);
    assert.match(mail.text, /1\. Scaglioni[^]*?⚠ penale in caso di recesso anticipato \(importo massimo nella scheda sintetica del venditore\)/);
    assert.match(mail.text, /⚠ penale in caso di recesso anticipato: Fino a 50 euro nel primo anno \(importo massimo/);
    assert.match(mail.text, /Le penali di recesso anticipato sono ammesse dal 2024/);
    assert.ok(!/condizioni limitanti:.*Recesso/.test(mail.text), 'not repeated among the limiting conditions');
    assert.match(mail.text, /CdispD stimato dal portale, 0,02 €\/kWh/);
  });

  it('explains the withdrawal charges only when an offer of the mail has them', () => {
    const plain = `<L>${SINGLE}${BANDED}</L>`;
    const r = rankOffers(plain, PARAMS, HOME, { eurPerKwh: { F1: 0.1, F2: 0.1, F3: 0.1 }, fixedPerYear: 72 }, NOW, '2026-12-18');
    const text = formatOffersMail(r).text;
    assert.ok(!text.includes('penale'), text);
    assert.match(text, /prezzo fisso per 12 mesi/);
  });

  it('says when an offer is cheaper', () => {
    const r = rankOffers(DOC, PARAMS, HOME, { eurPerKwh: { F1: 0.2, F2: 0.2, F3: 0.2 }, fixedPerYear: 72 }, NOW, '2026-12-18');
    assert.match(formatOffersMail(r).subject, /^offerte luce: Scaglioni costa \d+ € l'anno in meno \(−\d+,\d%\)$/);
  });
});

describe('Portale Offerte files and settings', () => {
  it('builds the addresses of a day, months not zero-padded', () => {
    assert.deepEqual(portalUrls('2027-03-05', 'https://x'), {
      offers: 'https://x/offerteML/2027_3/PO_Offerte_E_MLIBERO_20270305.xml',
      params: 'https://x/parametriML/2027_3/PO_Parametri_Mercato_Libero_E_20270305.csv',
    });
  });

  it('reads the parameters file, descriptions with commas included', () => {
    const p = parseParams('nome_parametro,valore,descrizione\ncdispd,0.016776,Corrispettivo, con virgola\nterna,0.000717,"Valori, tra virgolette"\n');
    assert.equal(p.get('cdispd'), 0.016776);
    assert.equal(p.get('terna'), 0.000717);
  });

  it('falls back to the previous days when today\'s files are not out yet', async () => {
    const asked: string[] = [];
    const fetchFn = (async (url: string) => {
      asked.push(url);
      if (url.includes('20261218')) return new Response('', { status: 404 });
      return new Response(url.endsWith('.xml') ? '<L><offerta></offerta></L>' : 'n,v,d\ncdispd,0.02,x');
    }) as unknown as typeof fetch;
    const day = await fetchPortal('2026-12-18', fetchFn, 'https://x');
    assert.equal(day.day, '2026-12-17');
    assert.equal(day.params.get('cdispd'), 0.02);
    assert.equal(asked.length, 3);
    await assert.rejects(fetchPortal('2026-12-18', (async () => new Response('', { status: 500 })) as unknown as typeof fetch, 'https://x'), /not reachable/);
  });

  it('reads the zone as ISTAT codes', () => {
    assert.equal(offersConfig({}), undefined);
    assert.deepEqual(offersConfig({ OFFERS_ZONE: '08/037/037006' }), { region: '08', province: '037', municipality: '037006', resident: true, portalUrl: 'https://www.ilportaleofferte.it/portaleOfferte/resources/opendata/csv' });
    assert.equal(offersConfig({ OFFERS_ZONE: '08/037/037006', TARIFF_RESIDENT: 'no' })!.resident, false);
    assert.throws(() => offersConfig({ OFFERS_ZONE: 'Bologna' }), /ISTAT codes/);
    assert.throws(() => offersConfig({ OFFERS_ZONE: '08/037/036006' }), /starts with its province/);
  });
});
