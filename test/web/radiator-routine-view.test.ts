import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, LIMITS, validateSettings } from '../../src/radiator/settings.ts';
import {
  describeRadiatorSettings,
  describeRun,
  fromForm,
  radiatorStop,
  routineState,
  sameSettings,
  toForm,
  windowsOf,
  type RoutineStatus,
} from '../../web/src/radiator-routine-view.ts';

const { enabled: _enabled, ...RULES } = DEFAULT_SETTINGS;
const NOW = 1_800_000_000;

describe('radiator routine: the form', () => {
  it('shows the settings and gives them back unchanged', () => {
    const form = toForm(DEFAULT_SETTINGS);
    assert.deepEqual(form.workdays[0], { from: '07:00', to: '08:00', ahead: true });
    assert.equal(form.numbers.awaySec, 12);
    const back = fromForm(form, LIMITS)!;
    assert.deepEqual(back, RULES);
    assert.ok(sameSettings(back, DEFAULT_SETTINGS));
    assert.ok(!sameSettings({ ...back, holidays: [] }, DEFAULT_SETTINGS));
  });

  it('takes 00:00 as midnight at the end of a window', () => {
    assert.deepEqual(windowsOf([{ from: '22:00', to: '00:00', ahead: false }]), [{ fromMin: 1320, toMin: 1440, ahead: false }]);
    assert.equal(toForm({ ...DEFAULT_SETTINGS, workdays: [{ fromMin: 1320, toMin: 1440, ahead: false }] }).workdays[0]!.to, '00:00');
  });

  it('puts the windows in order and refuses the ones the app would refuse', () => {
    const row = (from: string, to: string) => ({ from, to, ahead: false });
    assert.deepEqual(windowsOf([row('19:00', '21:00'), row('07:00', '08:00')])!.map((w) => w.fromMin), [420, 1140]);
    assert.deepEqual(windowsOf([]), []);
    for (const rows of [[row('', '')], [row('09:00', '08:00')], [row('08:00', '08:00')], [row('07:00', '09:00'), row('08:30', '10:00')]]) assert.equal(windowsOf(rows), null);
  });

  it('is not valid with a number missing or out of its limits; valid ones pass the app\'s check', () => {
    const form = toForm(DEFAULT_SETTINGS);
    for (const target of [null, undefined, NaN, 30]) assert.equal(fromForm({ ...form, numbers: { ...form.numbers, target } }, LIMITS), null);
    const good = fromForm({ ...form, numbers: { ...form.numbers, target: 22.5, presentSec: 2 } }, LIMITS)!;
    assert.deepEqual([good.target, good.presentSec], [22.5, 7200]);
    assert.ok('settings' in validateSettings(good));
  });
});

describe('radiator routine: its state in words', () => {
  const idle = (reason: string | null, more: Partial<RoutineStatus> = {}): RoutineStatus => ({ enabled: true, running: null, idle: reason, window: null, boostUntil: null, temp: 20.8, lastMotion: NOW - 4 * 3600, outSince: null, failing: false, ...more });
  const say = (s: RoutineStatus) => routineState(s, DEFAULT_SETTINGS, NOW, () => '19:30');

  it('says what it does and why it does not heat', () => {
    assert.equal(say(idle(null, { enabled: false })).value, 'spenta');
    const running = { start: NOW - 720, reason: 'window', tempStart: 19.8, sec: 720 };
    assert.deepEqual(say(idle(null, { running })), { value: 'scalda', sub: 'da 12 min, fino a 21 °C', tone: 'on' });
    assert.equal(say(idle(null, { running, boostUntil: NOW + 600 })).sub, 'da 12 min, fino a 21 °C o alle 19:30');
    assert.equal(say(idle('warm')).sub, 'caldo abbastanza: riparte sotto 20,5 °C');
    assert.deepEqual([say(idle('nobody')).value, say(idle('nobody')).sub], ['aspetta qualcuno', 'ultimo movimento in bagno 4 ore fa']);
    assert.equal(say(idle('away', { lastMotion: null })).sub, 'mai visto nessuno in bagno');
    const out = (sec: number) => say(idle('out', { outSince: NOW - sec }));
    assert.deepEqual([out(1500).value, out(1500).sub], ['siete fuori', 'da 25 min: riprende quando lo dite, o con un movimento in bagno']);
    assert.deepEqual([out(4000), out(30 * 3600)].map((s) => s.sub.split(':')[0]), ['da un’ora', 'da 30 ore']);
    assert.equal(say(idle('no_temp')).tone, 'warn');
    assert.equal(say(idle('hours')).sub, 'ora è fuori orario');
  });
});

describe('radiator routine: its events in words', () => {
  it('describes a change of the settings', () => {
    assert.equal(describeRadiatorSettings({ from: { enabled: false }, to: { enabled: true } }), 'Routine del termosifone attivata');
    assert.equal(
      describeRadiatorSettings({ from: { target: 21, awaySec: 43_200, workdays: DEFAULT_SETTINGS.workdays }, to: { target: 21.5, awaySec: 86_400, workdays: [] } }),
      'Routine del termosifone: temperatura del bagno 21 °C → 21,5 °C, casa vuota dopo 12 ore → 24 ore, lunedì–venerdì 07:00–08:00 in anticipo e 19:00–22:00 → mai',
    );
  });

  it('describes a run', () => {
    assert.equal(describeRun({ ts: NOW, tsEnd: NOW + 2460, data: { start: 'window', stop: 'warm', tempStart: 19.84, tempStop: 21.5 } }), '41 min, da 19,8 °C a 21,5 °C: temperatura raggiunta');
    assert.equal(describeRun({ ts: NOW, tsEnd: NOW + 20, data: { stop: 'altrove', tempStart: 19.8, tempStop: null } }), '1 min: spento a mano');
  });

  it('names every reason a run ends for', () => {
    for (const stop of ['warm', 'hours', 'nobody', 'away', 'no_temp', 'long', 'altrove', 'disattivata', 'app', 'timer']) assert.notEqual(radiatorStop(stop), stop);
  });
});
