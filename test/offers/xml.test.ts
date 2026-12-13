import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { child, childrenNamed, eachElement, parseXml, textAt } from '../../src/offers/xml.ts';

const DOC = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<ListaOfferteMercatoLibero xmlns="http://www.acquirenteunico.it/schemas/SII_AU/OffertaRetail/01">
  <!-- a comment -->
  <offerta>
    <DettaglioOfferta><NOME_OFFERTA>Luce &amp; Gas &#232; &#x20AC;</NOME_OFFERTA><DURATA>12</DURATA></DettaglioOfferta>
    <ComponenteImpresa><NOME>A</NOME><IntervalloPrezzi><PREZZO>0.1</PREZZO></IntervalloPrezzi><IntervalloPrezzi><PREZZO>0.2</PREZZO></IntervalloPrezzi></ComponenteImpresa>
    <Vuoto/>
  </offerta>
  <offerta><DettaglioOfferta><NOME_OFFERTA><![CDATA[<b>Fissa</b>]]></NOME_OFFERTA></DettaglioOfferta></offerta>
</ListaOfferteMercatoLibero>`;

describe('XML of the offers', () => {
  it('reads elements, text and entities, and drops the rest', () => {
    const root = parseXml(DOC);
    assert.equal(root.name, 'ListaOfferteMercatoLibero');
    const first = childrenNamed(root, 'offerta')[0];
    assert.equal(textAt(first, 'DettaglioOfferta/NOME_OFFERTA'), 'Luce & Gas è €');
    assert.equal(textAt(first, 'DettaglioOfferta/DURATA'), '12');
    assert.deepEqual(childrenNamed(child(first, 'ComponenteImpresa'), 'IntervalloPrezzi').map((p) => textAt(p, 'PREZZO')), ['0.1', '0.2']);
    assert.equal(child(first, 'Vuoto')?.children.length, 0);
    assert.equal(textAt(first, 'Manca'), undefined);
  });

  it('walks a large document one element at a time', () => {
    const offers = [...eachElement(DOC, 'offerta')];
    assert.equal(offers.length, 2);
    assert.equal(textAt(offers[1], 'DettaglioOfferta/NOME_OFFERTA'), '<b>Fissa</b>');
  });

  it('reads attributes, quoted either way and with entities', () => {
    const el = parseXml(`<sheet name="uno &amp; due" r:id='rId1' sheetId="1"><c r="C14" t="s"/></sheet>`);
    assert.deepEqual(el.attrs, { name: 'uno & due', 'r:id': 'rId1', sheetId: '1' });
    assert.deepEqual(el.children[0]!.attrs, { r: 'C14', t: 's' });
  });

  it('drops namespace prefixes and refuses broken documents', () => {
    assert.equal(textAt(parseXml('<ns2:a xmlns:ns2="x"><ns2:b>1</ns2:b></ns2:a>'), 'b'), '1');
    assert.throws(() => parseXml('<a><b></a>'), /unexpected <\/a>/);
    assert.throws(() => parseXml('<a><b>'), /unclosed/);
    assert.throws(() => [...eachElement('<x><offerta><a/>', 'offerta')], /unclosed <offerta>/);
  });
});
