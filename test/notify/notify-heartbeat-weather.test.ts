import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Health } from '../../src/acquisition/acquisition.ts';
import { silentLogger } from '../../src/log.ts';
import { Heartbeat } from '../../src/monitor/heartbeat.ts';
import { ResendNotifier, SafeNotifier, type MailConfig, type Notifier } from '../../src/notify/notifier.ts';
import { fetchRecent, parseHourly } from '../../src/weather/open-meteo.ts';
import { loadConfig } from '../../src/config.ts';

class Recorder implements Notifier {
  messages: { subject: string; text: string }[] = [];
  fail = false;
  async send(subject: string, text: string) {
    if (this.fail) throw new Error('mail down');
    this.messages.push({ subject, text });
  }
}

const HEALTHY: Health = { ok: true, clockSynced: true, busDown: false, lastSuccessAgeSec: 30, lastFlushError: null };

describe('SafeNotifier', () => {
  it('caps the messages per hour and mentions the suppressed ones later', async () => {
    const inner = new Recorder();
    let now = 0;
    const n = new SafeNotifier(inner, silentLogger, 2, () => now);
    for (let i = 0; i < 4; i++) await n.send(`m${i}`, 'x');
    assert.deepEqual(inner.messages.map((m) => m.subject), ['m0', 'm1']);
    now = 3_600_001;
    await n.send('later', 'testo');
    assert.match(inner.messages.at(-1)!.text, /2 notifiche precedenti non inviate/);
  });

  it('never throws when sending fails', async () => {
    const inner = new Recorder();
    inner.fail = true;
    await new SafeNotifier(inner, silentLogger).send('s', 't');
  });
});

describe('ResendNotifier', () => {
  const config: MailConfig = { apiKey: 're_test', from: 'Pompa di calore <onboarding@resend.dev>', to: 'me@example.org', apiUrl: 'https://resend.test/emails' };
  const capture = (status: number, answer = '{"id":"1"}') => {
    const requests: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response(answer, { status });
    }) as typeof fetch;
    return { requests, notifier: new ResendNotifier(config, fetchFn) };
  };

  it('posts one JSON email with the key as bearer token', async () => {
    const { requests, notifier } = capture(200);
    await notifier.send('Report del 13/11', 'testo del report');
    assert.equal(requests.length, 1);
    const { url, init } = requests[0]!;
    assert.equal(url, 'https://resend.test/emails');
    assert.equal(init.method, 'POST');
    assert.deepEqual(init.headers, { Authorization: 'Bearer re_test', 'Content-Type': 'application/json' });
    assert.deepEqual(JSON.parse(init.body as string), {
      from: 'Pompa di calore <onboarding@resend.dev>',
      to: ['me@example.org'],
      subject: '[Pompa di calore] Report del 13/11',
      text: 'testo del report',
    });
  });

  it('fails with the HTTP status and Resend message, so SafeNotifier can log it', async () => {
    const { notifier } = capture(403, '{"message":"You can only send testing emails to your own email address"}');
    await assert.rejects(notifier.send('s', 't'), /Resend HTTP 403: .*own email address/);
  });
});

describe('Heartbeat', () => {
  const setup = (answers: Record<string, boolean | 'throw'>) => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => {
      calls.push(url);
      const a = answers[url];
      if (a === 'throw') throw new Error('network down');
      return new Response(null, { status: a ? 200 : 500 });
    }) as typeof fetch;
    const notifier = new Recorder();
    const hb = new Heartbeat({ systemUrl: 'https://hc/system', busUrl: 'https://hc/bus', outageNoticeSec: 3600 }, notifier, silentLogger, fetchFn);
    return { hb, calls, notifier, answers };
  };

  it('pings both checks when everything is fine', async () => {
    const { hb, calls } = setup({ 'https://hc/system': true, 'https://hc/bus': true });
    await hb.beat(HEALTHY, 1000);
    assert.deepEqual(calls, ['https://hc/system', 'https://hc/bus']);
  });

  it('does not ping the bus check while the bus is down or silent', async () => {
    const { hb, calls } = setup({ 'https://hc/system': true });
    await hb.beat({ ...HEALTHY, busDown: true }, 1000);
    await hb.beat({ ...HEALTHY, lastSuccessAgeSec: 20 * 60 }, 1300);
    assert.deepEqual(calls, ['https://hc/system', 'https://hc/system']);
  });

  it('does not ping the system check when the database cannot be written', async () => {
    const { hb, calls } = setup({});
    await hb.beat({ ...HEALTHY, busDown: true, lastFlushError: 'disk I/O error' }, 1000);
    assert.deepEqual(calls, []);
  });

  it('sends a summary when the connection comes back after more than an hour', async () => {
    const { hb, notifier, answers } = setup({ 'https://hc/system': 'throw', 'https://hc/bus': 'throw' });
    const t0 = Date.parse('2026-11-13T13:10:00Z') / 1000;
    await hb.beat(HEALTHY, t0);
    await hb.beat(HEALTHY, t0 + 1800);
    answers['https://hc/system'] = true;
    await hb.beat(HEALTHY, t0 + 2 * 3600);
    assert.equal(notifier.messages.length, 1);
    assert.match(notifier.messages[0]!.text, /dalle 13\/11, 14:10 alle 13\/11, 16:10/);
    await hb.beat(HEALTHY, t0 + 3 * 3600);
    assert.equal(notifier.messages.length, 1);
  });

  it('stays quiet after a short outage', async () => {
    const { hb, notifier, answers } = setup({ 'https://hc/system': 'throw' });
    await hb.beat(HEALTHY, 0);
    answers['https://hc/system'] = true;
    await hb.beat(HEALTHY, 1200);
    assert.equal(notifier.messages.length, 0);
  });
});

describe('Open-Meteo', () => {
  const body = { hourly: { time: [1794520800, 1794524400, 1794528000], temperature_2m: [9.5, null, 10.1] } };

  it('parses hourly temperatures, skipping missing values', () => {
    assert.deepEqual(parseHourly(body), [
      { ts: 1794520800, temp: 9.5 },
      { ts: 1794528000, temp: 10.1 },
    ]);
  });

  it('rejects unexpected answers', () => {
    assert.throws(() => parseHourly({ error: true, reason: 'quota' }));
  });

  it('asks for the last 7 days of the given place and keeps only past hours', async () => {
    let requested = '';
    const fetchFn = (async (url: string) => {
      requested = url;
      return Response.json(body);
    }) as typeof fetch;
    const rows = await fetchRecent({ latitude: 44.494, longitude: 11.343 }, 1794524400, fetchFn);
    assert.match(requested, /latitude=44\.494&longitude=11\.343&hourly=temperature_2m&past_days=7/);
    assert.deepEqual(rows.map((r) => r.ts), [1794520800]);
  });
});

describe('loadConfig', () => {
  it('has working defaults (no email, no healthchecks)', () => {
    const c = loadConfig({});
    assert.equal(c.mail, undefined);
    assert.equal(c.healthcheckSystemUrl, undefined);
    assert.equal(c.rawRetentionDays, 395);
  });

  it('builds the Resend settings, with the onboarding sender by default', () => {
    const c = loadConfig({ RESEND_API_KEY: 're_x', MAIL_TO: 'me@example.org' });
    assert.deepEqual(c.mail, { apiKey: 're_x', from: 'Pompa di calore <onboarding@resend.dev>', to: 'me@example.org', apiUrl: 'https://api.resend.com/emails' });
    assert.equal(loadConfig({ RESEND_API_KEY: 're_x', MAIL_TO: 'me@example.org', MAIL_FROM: 'pdc@casa.example' }).mail?.from, 'pdc@casa.example');
  });

  it('refuses incomplete or invalid settings', () => {
    assert.throws(() => loadConfig({ RESEND_API_KEY: 're_x' }), /MAIL_TO/);
    assert.throws(() => loadConfig({ FLUSH_INTERVAL_SEC: 'soon' }));
    assert.throws(() => loadConfig({ WEATHER_LATITUDE: 'north' }));
  });
});
