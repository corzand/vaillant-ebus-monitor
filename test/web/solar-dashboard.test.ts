import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bucketSeconds, heatPumpQuarters, houseStack, plugQuarters, quarterKw, solarTotals, type SolarRow } from '../../web/src/solar.ts';

const Q = 1_796_828_400; // a quarter start
const close = (actual: number | null | undefined, expected: number) => assert.ok(actual !== null && actual !== undefined && Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

const row = (ts: number, r: Partial<SolarRow>): SolarRow => ({
  ts,
  pvWh: 0,
  importWh: 0,
  exportWh: 0,
  chargeWh: 0,
  dischargeWh: 0,
  batteryWh: null,
  batterySoe: null,
  loadWh: 0,
  ev: null,
  ...r,
});

describe('dashboard: house and photovoltaic', () => {
  it('averages minute readings on the quarter, with at least 8 of them', () => {
    const ts = Array.from({ length: 15 }, (_, i) => Q + i * 60).concat([Q + 900, Q + 960]);
    const values = ts.map((_, i) => (i < 15 ? (i < 5 ? 1 : 0.4) : 2));
    const [first, second, third] = heatPumpQuarters({ ts, values, resolution: 'raw' }, [Q, Q + 900, Q + 1800]);
    close(first, (5 * 1 + 10 * 0.4) / 15);
    assert.equal(second, null, 'only 2 readings');
    assert.equal(third, null);
  });

  it('skips missing readings when counting', () => {
    const ts = Array.from({ length: 15 }, (_, i) => Q + i * 60);
    const values = ts.map((_, i) => (i < 8 ? 0.5 : null));
    assert.deepEqual(heatPumpQuarters({ ts, values, resolution: 'raw' }, [Q]), [0.5]);
    assert.deepEqual(heatPumpQuarters({ ts, values: values.map((v, i) => (i === 0 ? null : v)), resolution: 'raw' }, [Q]), [null]);
  });

  it('spreads an hourly average on the four quarters of its hour', () => {
    const hour = Math.floor(Q / 3600) * 3600;
    const quarters = [hour, hour + 900, hour + 2700, hour + 3600];
    assert.deepEqual(heatPumpQuarters({ ts: [hour], values: [0.6], resolution: 'hour' }, quarters), [0.6, 0.6, 0.6, null]);
  });

  it('turns quarter energy into average power', () => {
    assert.equal(quarterKw(250), 1);
    assert.equal(quarterKw(null), null);
  });

  it('totals only the quarters with a complete balance', () => {
    const rows = [
      row(Q, { pvWh: 100, importWh: 50, exportWh: 20, chargeWh: 30, dischargeWh: 0, loadWh: 100, batterySoe: 0.3 }),
      row(Q + 900, { pvWh: null, importWh: 400, loadWh: null, batterySoe: 0.25 }),
      row(Q + 1800, { pvWh: 0, importWh: 0, dischargeWh: 200, loadWh: 200, batterySoe: null }),
    ];
    const t = solarTotals(rows, [0.2, 1, null]);
    assert.equal(t.complete, 2);
    close(t.loadKwh, 0.3);
    close(t.importKwh, 0.05);
    close(t.dischargeKwh, 0.2);
    assert.equal(t.lastSoe, 0.25);
    // Heat pump only where it was read: 0.2 kW × ¼ h against the 0.1 kWh of that quarter.
    close(t.heatPump?.kwh, 0.05);
    close(t.heatPump?.houseKwh, 0.1);
  });

  it('puts the plug power on the quarters, from minutes or from quarter averages', () => {
    const minutes = Array.from({ length: 15 }, (_, i) => Q + i * 60);
    close(plugQuarters({ ts: minutes, powerW: minutes.map(() => 480), resolution: 'raw' }, [Q, Q + 900])[0], 0.48);
    assert.equal(plugQuarters({ ts: minutes, powerW: minutes.map(() => 480), resolution: 'raw' }, [Q, Q + 900])[1], null);
    assert.deepEqual(plugQuarters({ ts: [Q, Q + 900], powerW: [2000, 2], resolution: 'quarter' }, [Q, Q + 900, Q + 1800]), [2, 0.002, null]);
  });

  it('gives the water-heater share of the house on its own quarters', () => {
    const rows = [row(Q, { loadWh: 400 }), row(Q + 900, { loadWh: 200 }), row(Q + 1800, { loadWh: null })];
    const t = solarTotals(rows, [null, null, null], [0.8, null, 1]);
    close(t.waterHeater?.kwh, 0.2); // 0.8 kW for a quarter; the third quarter has no complete balance
    close(t.waterHeater?.houseKwh, 0.4);
    assert.equal(t.waterHeater?.quarters, 1);
    assert.equal(solarTotals(rows, [null, null, null]).waterHeater, null);
  });

  it('splits the house into heating, hot water and the rest, never below zero', () => {
    const q = [Q, Q + 900, Q + 1800];
    const st = houseStack(q, [2, 1, null], [0.5, null, 0.4], [0.3, 0.2, 0.1], [1, null, 0], 900);
    assert.deepEqual(st.ts, [Q, Q + 900], 'a quarter without the house balance is left out');
    assert.deepEqual(st.heating, [0.5, 0]);
    assert.deepEqual(st.hotWater, [0.3, 0.2]);
    close(st.rest[0], 1.2);
    close(st.rest[1], 0.8); // a missing heat-pump value falls into the rest
    assert.deepEqual(st.pv, [1, null]);
    assert.deepEqual(houseStack([Q], [0.5], [0.4], [0.3], [0], 900).rest, [0]);
  });

  it('averages the quarters of each hour', () => {
    const hour = Math.floor(Q / 3600) * 3600;
    const q = [hour, hour + 900, hour + 1800, hour + 2700, hour + 3600];
    const st = houseStack(q, [1, 1, 3, 3, 5], [0, 0, 2, 2, 0], [], [0, 0, 0, 0, 0], 3600);
    assert.deepEqual(st.ts, [hour, hour + 3600]);
    assert.deepEqual(st.heating, [1, 0]);
    assert.deepEqual(st.rest, [1, 5]);
  });

  it('puts each car between the heat pumps and the rest', () => {
    const hour = Math.floor(Q / 3600) * 3600;
    const q = [hour, hour + 900, hour + 1800, hour + 2700];
    const ev = [{ car: 'A', kw: 2.4 }, { car: 'A', kw: 2.4 }, { car: 'B', kw: 3 }, null];
    const st = houseStack(q, [3, 3, 4, 1], [0.2, 0.2, 0.2, 0.2], [], [0, 0, 0, 0], 900, ev, ['A', 'B']);
    assert.deepEqual(st.cars['A'], [2.4, 2.4, 0, 0]);
    assert.deepEqual(st.cars['B'], [0, 0, 3, 0]);
    close(st.rest[0], 0.4);
    close(st.rest[2], 0.8);
    close(st.rest[3], 0.8);
    const hourly = houseStack(q, [3, 3, 4, 1], [0.2, 0.2, 0.2, 0.2], [], [0, 0, 0, 0], 3600, ev, ['A', 'B']);
    close(hourly.cars['A']![0], 1.2);
    close(hourly.cars['B']![0], 0.75);
    assert.deepEqual(houseStack(q, [1, 1, 1, 1], [], [], [0, 0, 0, 0], 900).cars, {}, 'no cars configured');
  });

  it('totals each car: energy, sessions started in the span, energy with an uncertain car', () => {
    const ev = (car: string, session: number, certainty: string) => ({ car, certainty, session, wh: 600 });
    const rows = [
      row(Q, { loadWh: 700, ev: ev('A', Q - 900, 'likely') }), // started before the span: not counted as a session here
      row(Q + 900, { loadWh: 700, ev: ev('A', Q + 900, 'uncertain') }),
      row(Q + 1800, { loadWh: 700, ev: ev('A', Q + 900, 'uncertain') }),
      row(Q + 2700, { loadWh: 900, ev: ev('B', Q + 2700, 'sure') }),
      row(Q + 3600, { loadWh: 100 }),
    ];
    const t = solarTotals(rows, [null, null, null, null, null]);
    close(t.cars['A']!.kwh, 1.8);
    assert.equal(t.cars['A']!.sessions, 1);
    close(t.cars['A']!.uncertainKwh, 1.2);
    assert.deepEqual(t.cars['B'], { kwh: 0.6, sessions: 1, uncertainKwh: 0 });
  });

  it('widens the bars with the span', () => {
    assert.equal(bucketSeconds(86_400), 900);
    assert.equal(bucketSeconds(7 * 86_400), 3600);
    assert.equal(bucketSeconds(30 * 86_400), 86_400);
  });

  it('has no heat-pump share without readings', () => {
    assert.equal(solarTotals([row(Q, { loadWh: 100 })], [null]).heatPump, null);
  });
});
