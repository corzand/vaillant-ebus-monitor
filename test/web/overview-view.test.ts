import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ago, heatPumpToday, kwh, problemView, versus } from '../../web/src/overview-view.ts';

const at = (ts: number) => `@${ts}`;

describe('overview texts', () => {
  it('says how long ago in minutes, hours or days', () => {
    assert.equal(ago(40), '1 min');
    assert.equal(ago(59 * 60), '59 min');
    assert.equal(ago(3 * 3600 + 600), '3 h');
    assert.equal(ago(47 * 3600), '47 h');
    assert.equal(ago(3 * 86_400), '3 giorni');
  });

  it('compares with yesterday at the same time, with the change only on a base worth comparing', () => {
    assert.equal(versus(6.1, 5.4, kwh), 'ieri 5,4 kWh · +13%');
    assert.equal(versus(4, 5, kwh), 'ieri 5,0 kWh · −20%');
    assert.equal(versus(5, 5, kwh), 'ieri 5,0 kWh · ±0%');
    assert.equal(versus(2, 0, kwh), 'ieri 0,0 kWh', 'nothing yesterday: no percentage');
    assert.equal(versus(null, 5, kwh), 'ieri 5,0 kWh');
    assert.equal(versus(5, null, kwh), undefined);
  });

  it('shows the heat pump estimate, or the compressor alone when there is none', () => {
    assert.deepEqual(heatPumpToday({ electricKwh: 6.1, compressorKwh: 5 }, { electricKwh: 5.4, compressorKwh: 4.5 }), {
      value: '≈ 6,1 kWh',
      sub: 'ieri 5,4 kWh · +13%',
      estimate: true,
    });
    assert.deepEqual(heatPumpToday({ electricKwh: null, compressorKwh: 3.9 }, { electricKwh: 5, compressorKwh: 3.9 }), {
      value: '3,9 kWh',
      sub: 'solo compressore · ieri 3,9 kWh · ±0%',
      estimate: false,
    });
    assert.equal(heatPumpToday({ electricKwh: null, compressorKwh: null }, { electricKwh: null, compressorKwh: null }).value, '—');
  });

  it('gives each problem a line, a tone and the section to look into', () => {
    const now = 100_000;
    assert.deepEqual(problemView({ kind: 'bus_down', lastSuccessAgeSec: 1800 }, now, at), { tone: 'bad', text: 'Bus eBUS non raggiungibile · ultima lettura 30 min fa', href: '#/eventi' });
    assert.equal(problemView({ kind: 'bus_down', lastSuccessAgeSec: null }, now, at).text, 'Bus eBUS non raggiungibile · nessuna lettura riuscita finora');
    assert.equal(problemView({ kind: 'anomaly', anomaly: 'short_cycle', count: 1, lastTs: 5 }, now, at).text, 'Anomalia: ciclo corto del compressore · alle @5');
    assert.equal(
      problemView({ kind: 'anomaly', anomaly: 'heater_on', count: 3, lastTs: 7 }, now, at).text,
      "Anomalia: resistenza elettrica accesa · 3 volte nelle ultime 24 ore, l'ultima alle @7",
    );
    assert.equal(problemView({ kind: 'anomaly', anomaly: 'new_rule', count: 1, lastTs: 7 }, now, at).text, 'Anomalia: new_rule · alle @7');
    assert.deepEqual(problemView({ kind: 'solar_stale', lastQuarterTs: now - 8 * 3600 - 900 }, now, at), { tone: 'warn', text: 'Dati SolarEdge fermi da 8 h', href: '#/energia' });
    assert.equal(problemView({ kind: 'solar_stale', lastQuarterTs: null }, now, at).text, 'Nessun dato da SolarEdge');
    assert.deepEqual(problemView({ kind: 'plug', device: 'dhw', lastReadingTs: now - 1200 }, now, at), {
      tone: 'warn',
      text: "La presa dell'acqua calda non risponde da 20 min",
      href: '#/acqua-calda',
    });
    assert.equal(problemView({ kind: 'plug', device: 'recirc', lastReadingTs: null }, now, at).text, 'La presa del ricircolo non ha ancora risposto');
    assert.deepEqual(problemView({ kind: 'plug', device: 'radiator', lastReadingTs: now - 1200 }, now, at), { tone: 'warn', text: 'Lo Shelly del termosifone non risponde da 20 min', href: '#/riscaldamento' });
    assert.equal(problemView({ kind: 'flush', error: 'disk full' }, now, at).tone, 'bad');
  });
});
