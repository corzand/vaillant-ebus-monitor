import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, validateSettings } from '../../src/radiator/settings.ts';
import { openDb, type Db } from '../../src/store/db.ts';
import { listEvents } from '../../src/store/queries.ts';

const T0 = 1_797_436_800;

describe('radiator settings', () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(join(mkdtempSync(join(tmpdir(), 'pdc-radiator-set-')), 's.db'));
  });

  it('start with the routine off, and the defaults are valid', () => {
    assert.equal(loadSettings(db).enabled, false);
    assert.deepEqual(validateSettings(DEFAULT_SETTINGS), { settings: DEFAULT_SETTINGS });
    assert.deepEqual(validateSettings(null), { settings: DEFAULT_SETTINGS });
  });

  it('refuse numbers out of their limits', () => {
    assert.deepEqual(validateSettings({ target: 30, hysteresis: 0, awaySec: 60, presentSec: 'x', enabled: 1 }), {
      errors: ['Routine attiva: sì o no', 'Temperatura (°C): tra 16 e 24', 'Isteresi (°C): tra 0.2 e 2', 'Casa vuota dopo (s): tra 21600 e 172800', 'Qualcuno in casa entro (s): tra 3600 e 43200'],
    });
    assert.ok('errors' in validateSettings({ target: Number.NaN }));
  });

  it('take up to three windows a day, in order, without overlaps', () => {
    const w = (fromMin: unknown, toMin: unknown, ahead: unknown = true) => ({ fromMin, toMin, ahead });
    const sorted = validateSettings({ workdays: [{ ...w(1140, 1320), extra: 1 }, w(420, 480)] });
    assert.ok('settings' in sorted);
    assert.deepEqual(sorted.settings.workdays, [w(420, 480), w(1140, 1320)]);
    assert.ok('settings' in validateSettings({ holidays: [] }), 'no window at all: never on that day');
    assert.ok('settings' in validateSettings({ holidays: [w(1200, 1440)] }), 'up to midnight');
    assert.ok('settings' in validateSettings({ holidays: [w(420, 480), w(480, 540)] }), 'one after the other');
    assert.deepEqual(validateSettings({ workdays: [w(420, 500), w(480, 540)] }), { errors: ['Giorni lavorativi: le fasce non si sovrappongono'] });
    assert.deepEqual(validateSettings({ holidays: [w(1, 2), w(3, 4), w(5, 6), w(7, 8)] }), { errors: ['Giorni festivi: al massimo 3 fasce'] });
    for (const bad of [w(480, 420), w(480, 480), w(420.5, 480), w(-1, 480), w(1300, 1500), w('7', 480), w(420, 480, 'yes'), null, 7]) {
      assert.ok('errors' in validateSettings({ workdays: [bad] }), JSON.stringify(bad));
    }
    assert.ok('errors' in validateSettings({ workdays: '07:00' }));
  });

  it('are saved with an event naming what changed, and nothing when nothing changed', () => {
    const next = { ...DEFAULT_SETTINGS, enabled: true, holidays: [] };
    assert.deepEqual(saveSettings(db, next, T0), { changed: ['enabled', 'holidays'] });
    assert.deepEqual(loadSettings(db), next);
    assert.deepEqual(saveSettings(db, structuredClone(next), T0 + 60), { changed: [] });
    const events = listEvents(db, 0, T0 + 3600, ['radiator_settings']);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0]!.data, { from: { enabled: false, holidays: DEFAULT_SETTINGS.holidays }, to: { enabled: true, holidays: [] } });
  });

  it('a stored value no longer allowed falls back to the defaults, routine off', () => {
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('radiator_settings', JSON.stringify({ ...DEFAULT_SETTINGS, enabled: true, target: 28 }));
    assert.deepEqual(loadSettings(db), DEFAULT_SETTINGS);
  });
});
