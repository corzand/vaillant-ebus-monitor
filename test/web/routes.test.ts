import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ROUTES, routeOf, swipeTarget } from '../../web/src/routes.ts';

describe('dashboard: sections and their addresses', () => {
  it('finds the section of an address, sub-addresses included', () => {
    assert.equal(routeOf('#/energia').id, 'energy');
    assert.equal(routeOf('#/energia/ricariche').id, 'energy');
    assert.equal(routeOf('#/riscaldamento/').id, 'heating');
    assert.equal(routeOf('#/acqua-calda').id, 'dhw');
    assert.equal(routeOf('#/eventi?x=1').id, 'events');
    assert.equal(routeOf('#/casa').id, 'home');
  });

  it('falls back to the overview', () => {
    assert.equal(routeOf('').id, 'overview');
    assert.equal(routeOf('#/').id, 'overview');
    assert.equal(routeOf('#/sconosciuta').id, 'overview');
  });

  it('gives every section but the overview and the home the period bar', () => {
    assert.deepEqual(ROUTES.filter((r) => !r.period).map((r) => r.id), ['overview', 'home']);
    assert.equal(new Set(ROUTES.map((r) => r.hash)).size, ROUTES.length);
  });

  it('moves to the next section with a swipe to the left, to the previous one to the right', () => {
    assert.equal(swipeTarget('overview', -120, 10, 250)?.id, 'home');
    assert.equal(swipeTarget('energy', 120, -10, 250)?.id, 'home');
    assert.equal(swipeTarget('heating', -90, 30, 600)?.id, 'dhw');
    assert.equal(swipeTarget('overview', 120, 0, 250), null, 'nothing before the first');
    assert.equal(swipeTarget('events', -120, 0, 250), null, 'nothing after the last');
  });

  it('ignores what is not a swipe: short, slanted or slow moves', () => {
    assert.equal(swipeTarget('energy', -50, 0, 200), null);
    assert.equal(swipeTarget('energy', -120, 70, 200), null, 'a scroll that drifts sideways');
    assert.equal(swipeTarget('energy', -120, 0, 1500), null, 'a slow drag');
  });
});
