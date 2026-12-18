import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { changedKeys, describeSettings, FIELDS, fromForm, limitOf, settingValue, stopLabel, toForm, type RecircSettings } from '../../web/src/recirc-view.ts';
import { DEFAULT_SETTINGS, LIMITS } from '../../src/recirc/settings.ts';
import { contextOf, inFilter } from '../../web/src/events-view.ts';

const NOW = 1_797_436_800;

describe('recirculation routine in the dashboard', () => {
  it('has a field for every rule of the app', () => {
    assert.deepEqual(FIELDS.map((f) => f.key).sort(), Object.keys(LIMITS).sort());
  });

  it('shows minutes where the app keeps seconds, and back in whole seconds', () => {
    const form = toForm(DEFAULT_SETTINGS as RecircSettings);
    assert.deepEqual(form, { startBelow: 30, rises: 2, minRunSec: 60, maxSec: 5, minPauseSec: 10, probeStaleSec: 75, fallbackSec: 4 });
    assert.deepEqual(fromForm(form), { startBelow: 30, rises: 2, minRunSec: 60, maxSec: 300, minPauseSec: 600, probeStaleSec: 4500, fallbackSec: 240 });
    assert.deepEqual(fromForm({ ...form, maxSec: 4.5, startBelow: 28.5, fallbackSec: undefined }), {
      startBelow: 28.5,
      rises: 2,
      minRunSec: 60,
      maxSec: 270,
      minPauseSec: 600,
      probeStaleSec: 4500,
      fallbackSec: null,
    });
  });

  it('gives the limits in the units of the form', () => {
    const max = FIELDS.find((f) => f.key === 'maxSec')!;
    assert.deepEqual(limitOf(max, LIMITS), [2, 8]);
    const below = FIELDS.find((f) => f.key === 'startBelow')!;
    assert.deepEqual(limitOf(below, LIMITS), [20, 40]);
  });

  it('names the fields that changed', () => {
    const a = fromForm(toForm(DEFAULT_SETTINGS as RecircSettings));
    assert.deepEqual(changedKeys(a, a), []);
    assert.deepEqual(changedKeys({ ...a, maxSec: 240, rises: 3 }, a), ['rises', 'maxSec']);
  });

  it('describes its events', () => {
    assert.equal(describeSettings({ from: { enabled: false }, to: { enabled: true } }), 'Routine del ricircolo attivata');
    assert.equal(describeSettings({ from: { enabled: true }, to: { enabled: false } }), 'Routine del ricircolo spenta');
    assert.equal(
      describeSettings({ from: { maxSec: 300, startBelow: 30 }, to: { maxSec: 270, startBelow: 28.5 } }),
      'Routine del ricircolo: durata massima 5 min → 4,5 min, parte solo con il tubo sotto 30 °C → 28,5 °C',
    );
    assert.equal(settingValue('rises', 3), '3');
    assert.equal(stopLabel('rising'), 'il tubo sale');
    assert.equal(stopLabel('altrove'), 'spenta a mano');
  });

  it('lists its changes among the settings, opened on Acqua calda', () => {
    assert.ok(inFilter('recirc_settings', 'settings'));
    assert.ok(!inFilter('recirc_auto', 'all'), 'its runs are listed in Acqua calda');
    assert.deepEqual(contextOf({ kind: 'recirc_settings', ts: NOW - 3 * 86_400, tsEnd: null }, NOW), { hash: '#/acqua-calda', from: NOW - 4 * 86_400, to: NOW - 2 * 86_400 });
  });
});
