import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ROUTES, routeOf } from '../../web/src/routes.ts';

describe('dashboard: sections and their addresses', () => {
  it('finds the section of an address, sub-addresses included', () => {
    assert.equal(routeOf('#/energia').id, 'energy');
    assert.equal(routeOf('#/energia/ricariche').id, 'energy');
    assert.equal(routeOf('#/riscaldamento/').id, 'heating');
    assert.equal(routeOf('#/acqua-calda').id, 'dhw');
    assert.equal(routeOf('#/eventi?x=1').id, 'events');
  });

  it('falls back to the overview', () => {
    assert.equal(routeOf('').id, 'overview');
    assert.equal(routeOf('#/').id, 'overview');
    assert.equal(routeOf('#/sconosciuta').id, 'overview');
  });

  it('gives every section but the overview the period bar', () => {
    assert.deepEqual(ROUTES.filter((r) => !r.period).map((r) => r.id), ['overview']);
    assert.equal(new Set(ROUTES.map((r) => r.hash)).size, ROUTES.length);
  });
});
