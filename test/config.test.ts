import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chargingConfig, gridCorrection, loadConfig } from '../src/config.ts';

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

describe('grid meter correction settings', () => {
  it('is off without SOLAREDGE_GRID_SCALE', () => {
    assert.equal(gridCorrection({}), undefined);
  });

  it('reads the scale, the offset and the end date', () => {
    assert.deepEqual(gridCorrection({ SOLAREDGE_GRID_SCALE: '0.70' }), { scale: 0.7, offsetWh: 0 });
    assert.deepEqual(gridCorrection({ SOLAREDGE_GRID_SCALE: '0.70', SOLAREDGE_GRID_OFFSET_WH: '6', SOLAREDGE_GRID_CORRECTION_UNTIL: '2027-01-15' }), {
      scale: 0.7,
      offsetWh: 6,
      until: Date.parse('2027-01-15T00:00:00+01:00') / 1000,
    });
  });

  it('travels with the SolarEdge settings', () => {
    const c = loadConfig({ SOLAREDGE_CLIENT_ID: 'a', SOLAREDGE_CLIENT_SECRET: 'b', SOLAREDGE_SITE_ID: '1', SOLAREDGE_GRID_SCALE: '0.7' });
    assert.deepEqual(c.solarEdge?.gridCorrection, { scale: 0.7, offsetWh: 0 });
  });

  it('refuses settings it cannot read', () => {
    assert.throws(() => gridCorrection({ SOLAREDGE_GRID_SCALE: '0' }), /between 0 and 2/);
    assert.throws(() => gridCorrection({ SOLAREDGE_GRID_SCALE: '0.7', SOLAREDGE_GRID_OFFSET_WH: '-1' }), /negative/);
    assert.throws(() => gridCorrection({ SOLAREDGE_GRID_OFFSET_WH: '6' }), /need SOLAREDGE_GRID_SCALE/);
    assert.throws(() => gridCorrection({ SOLAREDGE_GRID_SCALE: '0.7', SOLAREDGE_GRID_CORRECTION_UNTIL: 'gennaio' }), /YYYY-MM-DD/);
  });
});

describe('recirculation control settings', () => {
  const recirc = { TUYA_RECIRC_HOST: '10.0.0.2', TUYA_RECIRC_ID: 'recirc', TUYA_RECIRC_KEY: '0123456789abcdef', RECIRC_PROBE_TOPIC: 'zigbee2mqtt/pipe' };
  const dhw = { TUYA_DHW_HOST: '10.0.0.3', TUYA_DHW_ID: 'dhw', TUYA_DHW_KEY: 'fedcba9876543210' };

  it('is off unless RECIRC_CONTROL=on', () => {
    assert.equal(loadConfig({ ...recirc, ...dhw }).recircControl, false);
    assert.equal(loadConfig({ ...recirc, ...dhw, RECIRC_CONTROL: 'yes' }).recircControl, false);
    assert.equal(loadConfig({ ...recirc, ...dhw, RECIRC_CONTROL: 'on' }).recircControl, true);
  });

  it('needs the probe and the recirculation plug', () => {
    assert.throws(() => loadConfig({ ...dhw, RECIRC_CONTROL: 'on', RECIRC_PROBE_TOPIC: 'zigbee2mqtt/pipe' }), /needs RECIRC_PROBE_TOPIC and TUYA_RECIRC_/);
    const { RECIRC_PROBE_TOPIC: _topic, ...noProbe } = recirc;
    assert.throws(() => loadConfig({ ...noProbe, RECIRC_CONTROL: 'on' }), /needs RECIRC_PROBE_TOPIC/);
  });

  it('refuses to switch the water heater: the plug must differ from TUYA_DHW_*', () => {
    assert.throws(() => loadConfig({ ...recirc, ...dhw, TUYA_RECIRC_ID: 'dhw', RECIRC_CONTROL: 'on' }), /different plug/);
    assert.throws(() => loadConfig({ ...recirc, ...dhw, TUYA_RECIRC_HOST: '10.0.0.3', RECIRC_CONTROL: 'on' }), /different plug/);
  });
});

describe('power strip settings', () => {
  const strip = { TUYA_STRIP_HOST: '10.0.0.5', TUYA_STRIP_KEY: '0123456789abcdef', TUYA_STRIP_DHW_OUTLET: '1', TUYA_STRIP_RECIRC_OUTLET: '2' };
  const control = { RECIRC_CONTROL: 'on', RECIRC_PROBE_TOPIC: 'zigbee2mqtt/pipe' };

  it('reads the outlets of the water heater and of the pump', () => {
    assert.equal(loadConfig({}).strip, undefined);
    assert.deepEqual(loadConfig(strip).strip, { host: '10.0.0.5', port: 6668, localKey: '0123456789abcdef', timeoutMs: 3000, dhwOutlet: 1, recircOutlet: 2, recircW: 7.5 });
    assert.equal(loadConfig({ ...strip, TUYA_STRIP_RECIRC_W: '9' }).strip?.recircW, 9);
  });

  it('refuses the water heater and the pump on the same outlet, control or not', () => {
    assert.throws(() => loadConfig({ ...strip, TUYA_STRIP_RECIRC_OUTLET: '1' }), /must differ/);
    assert.throws(() => loadConfig({ ...strip, ...control, TUYA_STRIP_RECIRC_OUTLET: '1' }), /must differ/);
  });

  it('refuses incomplete or impossible settings', () => {
    assert.throws(() => loadConfig({ TUYA_STRIP_HOST: '10.0.0.5' }), /go together/);
    assert.throws(() => loadConfig({ ...strip, TUYA_STRIP_KEY: 'short' }), /16 characters/);
    assert.throws(() => loadConfig({ ...strip, TUYA_STRIP_DHW_OUTLET: '', TUYA_STRIP_RECIRC_OUTLET: '' }), /needs TUYA_STRIP_DHW_OUTLET or/);
    for (const bad of ['0', '4', 'two', '1.0']) assert.throws(() => loadConfig({ ...strip, TUYA_STRIP_RECIRC_OUTLET: bad }), /expected 1, 2 or 3/);
    for (const bad of ['0', '-3', '900', 'x']) assert.throws(() => loadConfig({ ...strip, TUYA_STRIP_RECIRC_W: bad }), /1 to 200 W/);
  });

  it('takes an "away" switch on an outlet of its own, for the radiator routine', () => {
    const radiator = { RADIATOR_CONTROL: 'on', SHELLY_RADIATOR_HOST: '10.0.0.6', HUE_BRIDGE: '10.0.0.7', HUE_KEY: 'key' };
    assert.equal(loadConfig(strip).strip?.awayOutlet, undefined);
    assert.equal(loadConfig({ ...strip, ...radiator, TUYA_STRIP_AWAY_OUTLET: '3' }).strip?.awayOutlet, 3);
    for (const taken of ['1', '2']) assert.throws(() => loadConfig({ ...strip, ...radiator, TUYA_STRIP_AWAY_OUTLET: taken }), /AWAY_OUTLET must differ/);
    assert.throws(() => loadConfig({ ...strip, TUYA_STRIP_AWAY_OUTLET: '3' }), /needs RADIATOR_CONTROL=on/);
  });

  it('asks who is at home only with PRESENCE_QUESTION=on, and only with the "away" outlet', () => {
    const away = { ...strip, RADIATOR_CONTROL: 'on', SHELLY_RADIATOR_HOST: '10.0.0.6', HUE_BRIDGE: '10.0.0.7', HUE_KEY: 'key', TUYA_STRIP_AWAY_OUTLET: '3' };
    assert.equal(loadConfig(away).presenceQuestion, false);
    assert.equal(loadConfig({ ...away, PRESENCE_QUESTION: 'on' }).presenceQuestion, true);
    for (const without of [{}, strip]) assert.throws(() => loadConfig({ ...without, PRESENCE_QUESTION: 'on' }), /PRESENCE_QUESTION/);
  });

  it('guards the water heater\'s outlet only with DHW_OUTLET_GUARD=on, and only on the strip', () => {
    assert.equal(loadConfig(strip).dhwOutletGuard, false);
    assert.equal(loadConfig({ ...strip, DHW_OUTLET_GUARD: 'yes' }).dhwOutletGuard, false);
    assert.equal(loadConfig({ ...strip, DHW_OUTLET_GUARD: 'on' }).dhwOutletGuard, true);
    assert.throws(() => loadConfig({ DHW_OUTLET_GUARD: 'on' }), /needs TUYA_STRIP_HOST and TUYA_STRIP_DHW_OUTLET/);
    assert.throws(() => loadConfig({ ...strip, TUYA_STRIP_DHW_OUTLET: '', DHW_OUTLET_GUARD: 'on' }), /needs TUYA_STRIP_HOST and TUYA_STRIP_DHW_OUTLET/);
  });

  it('lets the routine switch the pump on the strip, without TUYA_RECIRC_*', () => {
    assert.equal(loadConfig({ ...strip, ...control }).recircControl, true);
    const { TUYA_STRIP_RECIRC_OUTLET: _outlet, ...noPump } = strip;
    assert.throws(() => loadConfig({ ...noPump, ...control }), /TUYA_STRIP_RECIRC_OUTLET/);
  });
});

describe('electric radiator settings', () => {
  it('is read only with an address, on port 80 unless said otherwise', () => {
    assert.equal(loadConfig({}).plugs.radiator, undefined);
    assert.deepEqual(loadConfig({ SHELLY_RADIATOR_HOST: '10.0.0.4' }).plugs.radiator, { host: '10.0.0.4', port: 80, timeoutMs: 3000 });
  });

  it('refuses an address with a path or a query: a GET can switch a Shelly', () => {
    for (const host of ['10.0.0.4/relay/0?turn=on', 'http://10.0.0.4', '10.0.0.4:81', 'user@10.0.0.4']) {
      assert.throws(() => loadConfig({ SHELLY_RADIATOR_HOST: host }), /a name or an IP address/, host);
    }
  });

  it('switches the Shelly only with RADIATOR_CONTROL=on, which needs the Shelly and the bathroom\'s sensor', () => {
    const radiator = { SHELLY_RADIATOR_HOST: '10.0.0.4', HUE_BRIDGE: '10.0.0.6', HUE_KEY: 'key' };
    assert.equal(loadConfig(radiator).radiatorControl, false);
    assert.equal(loadConfig({ ...radiator, RADIATOR_CONTROL: 'yes' }).radiatorControl, false);
    assert.equal(loadConfig({ ...radiator, RADIATOR_CONTROL: 'on' }).radiatorControl, true);
    assert.throws(() => loadConfig({ ...radiator, SHELLY_RADIATOR_HOST: '', RADIATOR_CONTROL: 'on' }), /RADIATOR_CONTROL=on needs/);
    assert.throws(() => loadConfig({ SHELLY_RADIATOR_HOST: '10.0.0.4', RADIATOR_CONTROL: 'on' }), /RADIATOR_CONTROL=on needs/);
  });

  it('switches the lights only with HUE_LIGHTS_CONTROL=on, which needs the bridge', () => {
    const hue = { HUE_BRIDGE: '10.0.0.6', HUE_KEY: 'key' };
    assert.equal(loadConfig(hue).lightsControl, false);
    assert.equal(loadConfig({ ...hue, HUE_LIGHTS_CONTROL: 'yes' }).lightsControl, false);
    assert.equal(loadConfig({ ...hue, HUE_LIGHTS_CONTROL: 'on' }).lightsControl, true);
    assert.throws(() => loadConfig({ HUE_LIGHTS_CONTROL: 'on' }), /HUE_LIGHTS_CONTROL=on needs/);
  });

  it('moves the shutters only with TAHOMA_SHUTTERS_CONTROL=on, which needs the TaHoma', () => {
    const tahoma = { TAHOMA_HOST: '10.0.0.8', TAHOMA_TOKEN: 'token' };
    assert.equal(loadConfig({}).tahoma, undefined);
    assert.deepEqual(loadConfig(tahoma).tahoma, { host: '10.0.0.8', token: 'token' });
    assert.deepEqual(loadConfig({ ...tahoma, TAHOMA_HOST: 'http://127.0.0.1:8094' }).tahoma, { host: '127.0.0.1', token: 'token', httpPort: 8094 });
    assert.deepEqual([loadConfig(tahoma).shuttersControl, loadConfig({ ...tahoma, TAHOMA_SHUTTERS_CONTROL: 'on' }).shuttersControl], [false, true]);
    assert.throws(() => loadConfig({ TAHOMA_HOST: '10.0.0.8' }), /go together/);
    assert.throws(() => loadConfig({ ...tahoma, TAHOMA_HOST: '10.0.0.8/x' }), /expected a name/);
    assert.throws(() => loadConfig({ TAHOMA_SHUTTERS_CONTROL: 'on' }), /TAHOMA_SHUTTERS_CONTROL=on needs/);
  });
});

describe('pyronix', () => {
  const env = { PYRONIX_SYSTEM_ID: 'abcd2345', PYRONIX_APP_PASSWORD: 'installer-pw', PYRONIX_USER_CODE: '4826', ACCESS_TEAM_DOMAIN: 'example.cloudflareaccess.com', ACCESS_AUD: 'dashboard' };

  it('reads the alarm only with all of its credentials and with a login', () => {
    assert.equal(loadConfig({}).pyronix, undefined);
    assert.deepEqual(loadConfig(env).pyronix, { systemId: 'ABCD2345', appPassword: 'installer-pw', userCode: '4826', deviceName: 'Casa', url: 'wss://app.pyronixcloud.com' });
    assert.throws(() => loadConfig({ ...env, PYRONIX_USER_CODE: '' }), /go together/);
    assert.throws(() => loadConfig({ ...env, ACCESS_AUD: '' }), /only with a login/);
  });

  it('lets the areas be set and unset only when told, and with an alarm', () => {
    assert.equal(loadConfig(env).alarmAreasControl, false);
    assert.equal(loadConfig({ ...env, PYRONIX_AREAS_CONTROL: 'on' }).alarmAreasControl, true);
    assert.equal(loadConfig({ ...env, PYRONIX_AREAS_CONTROL: 'true' }).alarmAreasControl, false);
    assert.throws(() => loadConfig({ PYRONIX_AREAS_CONTROL: 'on' }), /needs PYRONIX_SYSTEM_ID/);
  });

  it('knows which output is the gate only when told: output 0 is one too', () => {
    assert.equal(loadConfig(env).alarmGateOutput, null);
    assert.equal(loadConfig({ ...env, PYRONIX_GATE_OUTPUT: '0' }).alarmGateOutput, 0);
    for (const wrong of ['on', '256', '-1']) assert.throws(() => loadConfig({ ...env, PYRONIX_GATE_OUTPUT: wrong }), /number of an output/);
    assert.throws(() => loadConfig({ PYRONIX_GATE_OUTPUT: '0' }), /needs PYRONIX_SYSTEM_ID/);
  });

  it('gives the watch the alarm only when told, and only what the dashboard may command', () => {
    assert.equal(loadConfig({ ...env, PYRONIX_AREAS_CONTROL: 'on', PYRONIX_GATE_OUTPUT: '0' }).alarmOnWatch, false);
    assert.equal(loadConfig({ ...env, PYRONIX_GATE_OUTPUT: '0', PYRONIX_WATCH: 'on' }).alarmOnWatch, true);
    assert.throws(() => loadConfig({ ...env, PYRONIX_WATCH: 'on' }), /needs PYRONIX_AREAS_CONTROL or PYRONIX_GATE_OUTPUT/);
  });

  it('takes commands by voice only with a long secret, and only for what the alarm may do', () => {
    const on = { ...env, PYRONIX_AREAS_CONTROL: 'on', PYRONIX_GATE_OUTPUT: '0', VOICE_TOKEN: 'x'.repeat(32) };
    assert.equal(loadConfig(env).voice, undefined);
    assert.deepEqual(loadConfig({ ...on, VOICE_GATE: 'on', VOICE_AREA: '2' }).voice, { token: 'x'.repeat(32), gate: true, area: 2 });
    assert.deepEqual(loadConfig({ ...on, VOICE_AREA: '0' }).voice, { token: 'x'.repeat(32), gate: false, area: 0 });
    assert.throws(() => loadConfig(on), /needs VOICE_GATE=on or VOICE_AREA/);
    assert.throws(() => loadConfig({ ...on, VOICE_TOKEN: 'short', VOICE_GATE: 'on' }), (e: Error) => /at least 32/.test(e.message) && !e.message.includes('short'));
    assert.throws(() => loadConfig({ ...on, VOICE_TOKEN: '', VOICE_AREA: '2' }), /need VOICE_TOKEN/);
    assert.throws(() => loadConfig({ ...on, VOICE_AREA: 'notte' }), /VOICE_AREA: expected/);
    assert.throws(() => loadConfig({ ...on, PYRONIX_GATE_OUTPUT: '', VOICE_GATE: 'on' }), /needs PYRONIX_GATE_OUTPUT/);
    assert.throws(() => loadConfig({ ...on, PYRONIX_AREAS_CONTROL: '', VOICE_AREA: '2' }), /needs PYRONIX_AREAS_CONTROL/);
  });

  it('sends the credentials to PyronixCloud only, and never writes them in an error', () => {
    assert.equal(loadConfig({ ...env, ACCESS_AUD: '', PYRONIX_URL: 'ws://127.0.0.1:8093' }).pyronix!.url, 'ws://127.0.0.1:8093');
    assert.throws(() => loadConfig({ ...env, PYRONIX_URL: 'ws://127.0.0.1:8093.example.org' }), /only for a fake cloud/);
    const wrong = { PYRONIX_SYSTEM_ID: 'ABCD2345'.repeat(4), PYRONIX_APP_PASSWORD: 'installer<pw', PYRONIX_USER_CODE: '48-26' };
    for (const [name, value] of Object.entries(wrong)) assert.throws(() => loadConfig({ ...env, [name]: value }), (err: Error) => err.message.includes(name) && !err.message.includes(value));
  });
});

describe('watch access', () => {
  it('is off without its tag, and never the dashboard\'s', () => {
    const env = { ACCESS_TEAM_DOMAIN: 'example.cloudflareaccess.com', ACCESS_AUD: 'dashboard' };
    assert.equal(loadConfig(env).watchAccess, undefined);
    assert.deepEqual(loadConfig({ ...env, ACCESS_WATCH_AUD: 'watch' }).watchAccess, { teamDomain: 'example.cloudflareaccess.com', aud: 'watch' });
    assert.throws(() => loadConfig({ ...env, ACCESS_WATCH_AUD: 'dashboard' }), /separate/);
    assert.throws(() => loadConfig({ ACCESS_WATCH_AUD: 'watch' }), /ACCESS_TEAM_DOMAIN/);
  });
});
