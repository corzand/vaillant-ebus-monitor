import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { answerOf, parseLink, requestOf } from '../../watch/shared/link.js';

const ID = '0123456789abcdef0123456789abcdef.access';
const SECRET = 'f'.repeat(64);

describe('watch link code', () => {
  it('reads address, id and secret, with the spaces a paste brings', () => {
    const link = parseLink(`  https://pdc.example.org/ ${ID}\n${SECRET} `)!;
    assert.deepEqual(link, { url: 'https://pdc.example.org/api/watch', host: 'pdc.example.org', id: ID, secret: SECRET });
    assert.deepEqual(requestOf(link), {
      url: 'https://pdc.example.org/api/watch',
      method: 'GET',
      headers: { 'CF-Access-Client-Id': ID, 'CF-Access-Client-Secret': SECRET },
    });
  });

  it('sends a command as JSON, to the same address with the same token', () => {
    const link = parseLink(`https://pdc.example.org ${ID} ${SECRET}`)!;
    const read = requestOf(link);
    assert.ok(!('body' in read), 'a reading carries no command');
    const command = requestOf(link, 'hot_water');
    assert.deepEqual(command, { url: read.url, method: 'POST', headers: { ...read.headers, 'Content-Type': 'application/json' }, body: '{"command":"hot_water"}' });
  });

  it('asks for a screen by its name, and takes the ones there are', () => {
    const link = parseLink(`https://pdc.example.org ${ID} ${SECRET}`)!;
    assert.equal(requestOf(link, undefined, 'lights').url, 'https://pdc.example.org/api/watch?screen=lights');
    assert.equal(requestOf(link, 'room:r1:on', 'lights').url, 'https://pdc.example.org/api/watch', 'a command knows its own');
    const screen = { title: 'Luci', screen: 'lights', screens: ['home', 'lights'] };
    assert.deepEqual(answerOf({ status: 200, body: { v: 1, at: '15:07', rows: [], ...screen } }), { at: '15:07', rows: [], ...screen });
  });

  it('refuses a code cut short, and an address where the token would travel in the clear', () => {
    for (const code of [undefined, null, '', 'https://pdc.example.org', `https://pdc.example.org ${ID}`, `http://pdc.example.org ${ID} ${SECRET}`, `https://pdc.example.org/x ${ID} ${SECRET}`, `https://pdc.example.org ${SECRET} ${ID}`]) {
      assert.equal(parseLink(code), null, String(code));
    }
  });
});

describe('watch answer', () => {
  const body = { v: 1, at: '15:07', rows: [{ label: 'Esterna', value: '5,3 °C', tone: 'off' }] };

  it('takes the question for the notification, and when to look again', () => {
    const notice = { id: '1', title: 'Siete in casa?', text: 'Nessun movimento' };
    const answer = answerOf({ status: 200, body: { ...body, notice, checkSec: 60 } });
    assert.deepEqual(answer, { at: '15:07', rows: body.rows, notice, checkSec: 60 });
  });

  it('takes when a screen asks again by itself, and asks without passing for a person', () => {
    assert.deepEqual(answerOf({ status: 200, body: { ...body, again: 4, waiting: true } }), { at: '15:07', rows: body.rows, again: 4, waiting: true });
    const link = parseLink(`https://pdc.example.org 0123abc.access ${'s'.repeat(24)}`)!;
    assert.deepEqual([requestOf(link, undefined, 'alarm').url, requestOf(link, undefined, 'alarm', true).url], ['https://pdc.example.org/api/watch?screen=alarm', 'https://pdc.example.org/api/watch?screen=alarm&auto=1']);
  });

  it('takes the rows, parsed or as text', () => {
    const expected = { at: '15:07', rows: body.rows };
    assert.deepEqual(answerOf({ status: 200, body }), expected);
    assert.deepEqual(answerOf({ status: 200, body: JSON.stringify(body) }), expected);
  });

  it('takes the command on offer and how the last one went', () => {
    const button = { command: 'hot_water', label: 'Acqua calda adesso', tone: 'go', confirm: 'Accendo?', yes: 'Accendi', busy: 'Accendo…' };
    const outcome = { done: true, message: 'Pompa accesa' };
    assert.deepEqual(answerOf({ status: 200, body: { ...body, button, outcome } }), { at: '15:07', rows: body.rows, button, outcome });
  });

  it('says what to do when there are none', () => {
    const error = (res: Parameters<typeof answerOf>[0]) => answerOf(res).error;
    assert.match(error({ status: 403, body: 'Forbidden' })!, /Accesso rifiutato/);
    assert.match(error({ status: 200, body: '<!DOCTYPE html><title>Sign in</title>' })!, /Accesso rifiutato/);
    assert.match(error({ status: 530, body: '' })!, /Raspberry/);
    assert.match(error({ status: 200, body: { ...body, v: 2 } })!, /Aggiorna/);
    assert.match(error({ status: 200, body: { error: 'x' } })!, /non valida/);
  });
});
