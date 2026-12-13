import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chargingConfig, loadConfig } from '../src/config.ts';

describe('car charging settings', () => {
  it('is off without EV_CARS', () => {
    assert.equal(chargingConfig({}), undefined);
    assert.equal(loadConfig({}).charging, undefined);
  });

  it('reads the cars, with an optional battery limit', () => {
    assert.deepEqual(chargingConfig({ EV_CARS: 'Car A:2.4, Car B:3.0:11' }), {
      cars: [
        { name: 'Car A', kw: 2.4 },
        { name: 'Car B', kw: 3.0, maxKwh: 11 },
      ],
    });
  });

  it('reads the heating bands of a winter without heat-pump readings', () => {
    const c = chargingConfig({
      EV_CARS: 'A:2.4',
      EV_BANDS_WEEKDAY: '06:00-09:00,13:00-19:45',
      EV_BANDS_WEEKEND: '7:00-9:45',
      EV_BANDS_UNTIL: '2026-04-15',
    })!;
    assert.deepEqual(c.bands, {
      weekday: [
        [360, 540],
        [780, 1185],
      ],
      weekend: [[420, 585]],
      until: Date.parse('2026-04-15T00:00:00+02:00') / 1000,
      heatPumpKw: 2.5,
    });
  });

  it('refuses settings it cannot read', () => {
    assert.throws(() => chargingConfig({ EV_CARS: 'A' }), /EV_CARS/);
    assert.throws(() => chargingConfig({ EV_CARS: 'A:-1' }), /EV_CARS/);
    assert.throws(() => chargingConfig({ EV_CARS: 'A:2.4,A:3' }), /differ/);
    assert.throws(() => chargingConfig({ EV_CARS: 'A:2.4', EV_BANDS_WEEKDAY: '06:00-09:00' }), /go together/);
    assert.throws(() => chargingConfig({ EV_CARS: 'A:2.4', EV_BANDS_WEEKDAY: '9-6', EV_BANDS_WEEKEND: '07:00-09:00', EV_BANDS_UNTIL: '2026-04-15' }), /EV_BANDS_WEEKDAY/);
    assert.throws(() => chargingConfig({ EV_CARS: 'A:2.4', EV_BANDS_WEEKDAY: '06:00-09:00', EV_BANDS_WEEKEND: '07:00-09:00', EV_BANDS_UNTIL: '15/04/2026' }), /EV_BANDS_UNTIL/);
  });
});
