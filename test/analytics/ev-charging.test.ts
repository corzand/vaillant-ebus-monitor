import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classify, detectCharging, QUARTER, type ChargingConfig, type HouseQuarter } from '../../src/analytics/ev-charging.ts';

const CARS = [
  { name: 'A', kw: 2.4 },
  { name: 'B', kw: 3.0, maxKwh: 11 },
];
const config: ChargingConfig = { cars: CARS };
/** Local midnight of a winter day (CET) and of a summer day (CEST). */
const WINTER = Date.parse('2026-01-14T00:00:00+01:00') / 1000;
const SUMMER = Date.parse('2026-10-14T00:00:00+02:00') / 1000;
const BASE = 0.3;

/** A house at BASE kW for `hours`, with extra loads added as [from hour, to hour, kW] (quarter-aligned). */
function house(start: number, hours: number, loads: [number, number, number][]): HouseQuarter[] {
  return Array.from({ length: hours * 4 }, (_, i) => {
    const h = i / 4;
    const extra = loads.filter(([a, b]) => h >= a && h < b).reduce((s, [, , kw]) => s + kw, 0);
    return { ts: start + i * QUARTER, kw: BASE + extra };
  });
}

const near = (actual: number, expected: number, tol = 1e-6) => assert.ok(Math.abs(actual - expected) <= tol, `${actual} ≠ ${expected}`);

describe('car charging recognition', () => {
  it('recognises a long charge and gives it to the only car that can take that much', () => {
    const [s, ...rest] = detectCharging(house(WINTER, 24, [[21, 24, 2.4], [0, 0, 0]]).concat(house(WINTER + 86400, 12, [[0, 5, 2.4]])), config);
    assert.equal(rest.length, 0);
    assert.equal(s!.car, 'A');
    assert.equal(s!.certainty, 'sure', '19 kWh do not fit in B (11 kWh)');
    near(s!.kwh, 8 * 2.4);
    near(s!.levelKw, 2.4);
    assert.equal(s!.start, WINTER + 21 * 3600);
    assert.equal(s!.end, WINTER + 86400 + 5 * 3600);
  });

  it('tells the cars apart by their power when the energy fits both', () => {
    const [b] = detectCharging(house(WINTER, 24, [[19, 21, 3.0]]), config);
    assert.equal(b!.car, 'B');
    assert.equal(b!.certainty, 'likely');
    const [a] = detectCharging(house(WINTER, 24, [[19, 21, 2.4]]), config);
    assert.equal(a!.car, 'A');
    assert.equal(a!.certainty, 'likely');
    const [between] = detectCharging(house(WINTER, 24, [[19, 21, 2.7]]), config);
    assert.equal(between!.certainty, 'uncertain');
  });

  it('counts the car at its level and leaves what runs with it to the house', () => {
    const [s] = detectCharging(house(WINTER, 24, [[18, 22, 2.4], [19, 20, 2.2]]), config);
    near(s!.kwh, 4 * 2.4);
    assert.equal(s!.car, 'A', 'the dryer on top does not make it the other car');
  });

  it('counts the partial quarters at both ends', () => {
    const q = house(WINTER, 24, [[19, 21, 3.0]]);
    q[19 * 4 - 1]!.kw = BASE + 1.0; // started 2/3 into the quarter
    q[21 * 4]!.kw = BASE + 2.0; // stopped 1/3 before its end
    const [s] = detectCharging(q, config);
    near(s!.kwh, 2 * 3.0 + 0.25 + 0.5);
    assert.equal(s!.start, WINTER + 19 * 3600 - QUARTER);
    assert.equal(s!.end, WINTER + 21 * 3600 + QUARTER);
  });

  it('takes 30–45 minutes only when perfectly flat at a car level', () => {
    assert.equal(detectCharging(house(WINTER, 24, [[20, 20.5, 2.4]]), config).length, 1);
    const q = house(WINTER, 24, [[20, 20.5, 2.4]]);
    q[20 * 4 + 1]!.kw = BASE + 3.2; // an oven peak: not flat
    assert.equal(detectCharging(q, config).length, 0);
  });

  it('ignores loads below a car and short peaks', () => {
    assert.deepEqual(detectCharging(house(WINTER, 24, [[12, 13, 1.5], [19, 19.25, 3.0]]), config), []);
  });

  it('needs a steady plateau: a run that keeps sagging under a car is not a car', () => {
    const q = house(WINTER, 24, [[6, 9, 2.4]]);
    for (let i = 6 * 4; i < 9 * 4; i += 3) q[i]!.kw = BASE + 1.75; // a heat pump modulating down
    assert.equal(detectCharging(q, config).length, 0);
  });

  it('gives no session without cars', () => {
    assert.deepEqual(detectCharging(house(WINTER, 24, [[19, 21, 2.4]]), { cars: [] }), []);
  });

  describe('heating bands of a winter without heat-pump readings', () => {
    const bands = { weekday: [[6 * 60, 9 * 60]] as [number, number][], weekend: [[7 * 60, 10 * 60]] as [number, number][], until: SUMMER + 30 * 86400, heatPumpKw: 2.5 };
    const banded: ChargingConfig = { cars: CARS, bands };

    it('takes a flat run inside a band for the heat pump', () => {
      assert.equal(detectCharging(house(WINTER, 24, [[6, 9, 2.4]]), banded).length, 0);
      assert.equal(detectCharging(house(WINTER, 24, [[6, 9, 2.4]]), config).length, 1, 'without bands it is a car');
    });

    it('reads the bands in local time, summer time included', () => {
      assert.equal(detectCharging(house(SUMMER, 24, [[6, 9, 2.4]]), banded).length, 0);
      assert.equal(detectCharging(house(SUMMER, 24, [[9, 12, 2.4]]), banded).length, 1);
    });

    it('applies the bands only before their end', () => {
      assert.equal(detectCharging(house(bands.until + 86400 * 7, 24, [[6, 9, 2.4]]), banded).length, 1);
    });

    it('recognises a car on top of the heat pump in a band', () => {
      const [s] = detectCharging(house(WINTER, 24, [[6, 9, 2.4], [6.5, 8.5, 2.4]]), banded);
      assert.ok(s, 'more than the heat pump can draw');
      near(s.kwh, 2 * 2.4, 0.5);
    });

    it('recognises a car stronger than the heat pump alone in a band', () => {
      const [s] = detectCharging(house(WINTER, 24, [[6.5, 8, 3.0]]), banded);
      assert.equal(s!.car, 'B');
      near(s!.kwh, 1.5 * 3.0);
    });

    it('keeps the band part of a charge that started outside it', () => {
      const [s] = detectCharging(house(WINTER, 24, [[4, 7, 2.4]]), banded);
      near(s!.kwh, 3 * 2.4);
    });
  });

  it('calibrates the power on the sessions whose car is certain', () => {
    // Three long charges of A measured at 2.8 kW (the season, the background) around a short one at 2.8.
    const days = [0, 2, 4].map((d) => house(WINTER + d * 86400, 24, [[14, 22, 2.8]])).flat();
    const short = house(WINTER + 6 * 86400, 24, [[19, 21, 2.8]]);
    const alone = detectCharging(short, config);
    assert.equal(alone[0]!.car, 'B', 'on its own 2.8 is closer to B');
    const all = detectCharging([...days, ...short], config);
    assert.equal(all.length, 4);
    assert.deepEqual(all.slice(0, 3).map((s) => s.certainty), ['sure', 'sure', 'sure']);
    assert.equal(all[3]!.car, 'A');
    assert.equal(all[3]!.certainty, 'likely');
  });

  it('estimates the car from the steps when the plateau sits on something else', () => {
    // 1.2 kW of cooling all afternoon, the car on top: the steps still measure the car.
    const [s] = detectCharging(house(SUMMER, 24, [[12, 23, 1.2], [15, 17, 2.4]]), config);
    near(s!.carKw, 2.4);
    assert.equal(s!.car, 'A');
  });
});

describe('car choice', () => {
  it('rules out a car the energy does not fit', () => {
    assert.deepEqual(classify(3.0, 20, CARS), { car: 'A', certainty: 'sure' });
    assert.deepEqual(classify(3.0, 12, CARS), { car: 'B', certainty: 'likely' }, 'within 10 % of the battery');
  });

  it('is likely within a third of the gap between the cars, uncertain beyond', () => {
    assert.equal(classify(2.55, 5, CARS).certainty, 'likely');
    assert.equal(classify(2.65, 5, CARS).certainty, 'uncertain');
    assert.equal(classify(2.65, 5, CARS).car, 'A');
  });

  it('is sure with a single car', () => {
    assert.deepEqual(classify(5, 50, [{ name: 'A', kw: 2.4 }]), { car: 'A', certainty: 'sure' });
  });
});
