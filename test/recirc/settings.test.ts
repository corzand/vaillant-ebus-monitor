import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_RULES } from '../../src/recirc/logic.ts';
import { DEFAULT_SETTINGS, LIMITS, loadSettings, rulesOf, saveSettings, validateSettings } from '../../src/recirc/settings.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';

const T0 = 1_797_436_800;

describe('recirculation settings', () => {
  let db: Db;

  beforeEach(() => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-recirc-set-')), 's.db'));
  });

  it('start with the routine off and the measured rules', () => {
    assert.deepEqual(loadSettings(db), { ...DEFAULT_RULES, enabled: false });
    assert.deepEqual(rulesOf(DEFAULT_SETTINGS), DEFAULT_RULES);
  });

  it('the defaults are within their own limits', () => {
    for (const [key, [min, max]] of Object.entries(LIMITS)) {
      const v = DEFAULT_RULES[key as keyof typeof DEFAULT_RULES];
      assert.ok(v >= min && v <= max, key);
    }
    assert.deepEqual(validateSettings(DEFAULT_SETTINGS), { settings: DEFAULT_SETTINGS });
  });

  it('refuse values out of their limits, a fractional count and a routine that is not on or off', () => {
    const checked = validateSettings({ ...DEFAULT_SETTINGS, startBelow: 45, maxSec: 30, rises: 1.5, fallbackSec: 'x', enabled: 'yes' });
    assert.deepEqual(checked, {
      errors: ['Parte sotto (°C): tra 20 e 40', 'Letture in salita: un numero intero', 'Durata massima (s): tra 120 e 480', 'Senza sonda accesa per (s): tra 60 e 480', 'Routine attiva: sì o no'],
    });
    assert.ok('errors' in validateSettings({ maxSec: Number.NaN }));
    assert.ok('errors' in validateSettings({ minPauseSec: Infinity }));
  });

  it('fill what is missing with the defaults and drop unknown keys', () => {
    assert.deepEqual(validateSettings({ startBelow: 28, pump: 'on' }), { settings: { ...DEFAULT_SETTINGS, startBelow: 28 } });
    assert.deepEqual(validateSettings(null), { settings: DEFAULT_SETTINGS });
  });

  it('are saved with an event naming what changed, and nothing when nothing changed', () => {
    assert.deepEqual(saveSettings(db, { ...DEFAULT_SETTINGS, enabled: true, maxSec: 240 }, T0), { changed: ['maxSec', 'enabled'] });
    assert.deepEqual(loadSettings(db), { ...DEFAULT_SETTINGS, enabled: true, maxSec: 240 });
    assert.deepEqual(saveSettings(db, { ...DEFAULT_SETTINGS, enabled: true, maxSec: 240 }, T0 + 60), { changed: [] });
    const events = listEvents(db, 0, T0 + 3600, ['recirc_settings']);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0]!.data, { from: { maxSec: 300, enabled: false }, to: { maxSec: 240, enabled: true } });
  });

  it('record the hours together, and take whole minutes of the day only', () => {
    saveSettings(db, { ...DEFAULT_SETTINGS, toMin: 22 * 60 }, T0);
    const events = listEvents(db, 0, T0 + 3600, ['recirc_settings']);
    assert.deepEqual(events[0]!.data, { from: { fromMin: 360, toMin: 1380 }, to: { fromMin: 360, toMin: 1320 } });
    assert.deepEqual(validateSettings({ fromMin: 360.5 }), { errors: ['Dalle (minuto del giorno): un numero intero'] });
    assert.deepEqual(validateSettings({ toMin: 1440 }), { errors: ['Alle (minuto del giorno): tra 0 e 1439'] });
    assert.deepEqual(validateSettings({ fromMin: 0, toMin: 0 }), { settings: { ...DEFAULT_SETTINGS, fromMin: 0, toMin: 0 } });
  });

  it('a stored value no longer allowed falls back to the defaults, routine off', () => {
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('recirc_settings', JSON.stringify({ ...DEFAULT_SETTINGS, enabled: true, maxSec: 3600 }));
    assert.deepEqual(loadSettings(db), DEFAULT_SETTINGS);
  });
});
