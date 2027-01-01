import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { layout, type Item, type Screen } from '../../watch/shared/layout.js';

const ROUND: Screen = { width: 466, height: 466, round: true };
const SQUARE: Screen = { width: 390, height: 450, round: false };
/** About how the watch's font runs: 0.55 of its size per character, 1.3 per line. */
const measure = (text: string, size: number, width: number) => Math.ceil((text.length * size * 0.55) / width) * size * 1.3;
const ROWS = [
  { label: 'Attenzione', value: '3 avvisi', detail: 'compressore acceso col caldo · ora del Pi da sincronizzare…', tone: 'bad' },
  { label: 'Pompa di calore', value: '0,62 kW', detail: 'mandata 27,1 °C · oggi 6,2 kWh', tone: 'on' },
  { label: 'Esterna', value: '5,3 °C', tone: 'off' },
];

/** Half the width of the round screen's visible line at `y`. */
const halfChord = (s: Screen, y: number) => Math.sqrt(Math.max(0, (s.width / 2) ** 2 - (y - s.height / 2) ** 2));
const fits = (s: Screen, i: Item, scrolled = 0) =>
  [i.y - scrolled, i.y + i.h - scrolled].every((y) => i.x >= s.width / 2 - halfChord(s, y) && i.x + i.w <= s.width / 2 + halfChord(s, y));

describe('watch layout', () => {
  for (const [name, screen] of [['round', ROUND], ['square', SQUARE]] as const) {
    it(`stacks the rows without overlaps, inside the ${name} screen's width`, () => {
      const items = layout(screen, { at: '15:07', rows: ROWS, busy: false }, measure);
      for (const i of items) assert.ok(i.x >= 0 && i.x + i.w <= screen.width, JSON.stringify(i));
      const blocks = items.filter((i) => i.kind !== 'text' || i.text.startsWith('Casa'));
      for (let n = 1; n < blocks.length; n++) assert.ok(blocks[n]!.y >= blocks[n - 1]!.y + blocks[n - 1]!.h, `block ${n}`);
      const cards = items.filter((i) => i.kind === 'card');
      assert.equal(cards.length, ROWS.length);
      const inCards = items.filter((i) => i.kind === 'text' && !i.text.startsWith('Casa'));
      assert.equal(inCards.length, 8, 'label, value and, when there is one, detail');
      for (const t of inCards) assert.ok(cards.some((c) => t.y >= c.y && t.y + t.h <= c.y + c.h && t.x >= c.x && t.x + t.w <= c.x + c.w), JSON.stringify(t));
    });
  }

  it('is not cut by the round edge: the title at the top, a card in the middle, the button at the end', () => {
    const items = layout(ROUND, { at: '15:07', rows: ROWS, busy: false }, measure);
    assert.ok(fits(ROUND, items[0]!), 'title');
    for (const card of items.filter((i) => i.kind === 'card')) assert.ok(fits(ROUND, card, card.y + card.h / 2 - ROUND.height / 2), 'card');
    const end = items.at(-1)!;
    assert.ok(fits(ROUND, items.find((i) => i.kind === 'button')!, end.y + end.h - ROUND.height), 'button');
  });

  it('gives a detail that does not fit one line the room of two', () => {
    const cards = layout(ROUND, { rows: ROWS, busy: false }, measure).filter((i) => i.kind === 'card');
    assert.ok(cards[0]!.h > cards[1]!.h && cards[1]!.h > cards[2]!.h);
  });

  it('shows a message alone in the middle, and above the rows when there are some', () => {
    const texts = (view: Parameters<typeof layout>[1]) => layout(ROUND, view, measure).filter((i) => i.kind === 'text');
    const alone = texts({ message: 'Il telefono non raggiunge casa', busy: false });
    assert.deepEqual(alone.map((t) => t.text), ['Casa', 'Il telefono non raggiunge casa']);
    assert.ok(fits(ROUND, alone[1]!) && alone[1]!.y > ROUND.height * 0.3);
    const above = layout(ROUND, { at: '15:07', rows: ROWS, message: 'Il telefono non raggiunge casa', busy: false }, measure);
    assert.ok(above.findIndex((i) => i.kind === 'text' && i.text.startsWith('Il telefono')) < above.findIndex((i) => i.kind === 'card'));
  });

  it('says on the button that it is waiting', () => {
    const button = (busy: boolean) => layout(ROUND, { busy }, measure).find((i) => i.kind === 'button')!;
    assert.deepEqual([button(true).text, button(false).text], ['Attendi…', 'Aggiorna']);
  });

  it('offers the notifications at the bottom, only where home has questions', () => {
    const last = (notices?: boolean) => layout(ROUND, { at: '15:07', rows: ROWS, notices, busy: false }, measure).filter((i) => i.kind === 'button').map((b) => [b.text, b.press]);
    assert.deepEqual(last(), [['Aggiorna', 'refresh']]);
    assert.deepEqual(last(false), [['Aggiorna', 'refresh'], ['Attiva notifiche', 'notices']]);
    assert.deepEqual(last(true).at(-1), ['Spegni notifiche', 'notices']);
    const [refresh, notices, end] = layout(ROUND, { rows: ROWS, notices: true, busy: false }, measure).slice(-3) as [Item, Item, Item];
    assert.ok(notices.y > refresh.y + refresh.h && end.y >= notices.y + notices.h);
  });

  const HOT = { command: 'hot_water', label: 'Acqua calda adesso', tone: 'go', confirm: 'Accendo la pompa del ricircolo?', yes: 'Accendi', busy: 'Accendo la pompa…' };
  const HEAT = { command: 'radiator', label: 'Scalda 30 min', tone: 'go', confirm: 'Scaldo il bagno per 30 minuti?', yes: 'Scalda', busy: 'Accendo il termosifone…' };
  const WITH = [...ROWS, { label: 'Bagno', value: '19,1 °C', detail: 'termosifone fermo', tone: 'off', button: HEAT }];
  const buttons = (items: Item[]) => items.filter((i) => i.kind === 'button');
  const texts = (items: Item[]) => items.flatMap((i) => (i.kind === 'text' ? [i.text] : []));

  for (const [name, screen] of [['round', ROUND], ['square', SQUARE]] as const) {
    it(`puts hot water at the top of the ${name} screen, and the others in the card they belong to`, () => {
      const items = layout(screen, { at: '15:07', rows: WITH, button: HOT, busy: false }, measure);
      const [hot, heat, refresh] = buttons(items) as [Item, Item, Item];
      assert.deepEqual(buttons(items).map((b) => [b.press, b.button?.command]), [['command', 'hot_water'], ['command', 'radiator'], ['refresh', undefined]]);
      for (const b of buttons(items)) assert.ok(b.text.length * b.size * 0.55 <= b.w, `${b.text}: on one line`);
      if (screen.round) assert.ok(fits(screen, hot));
      const cards = items.filter((i) => i.kind === 'card');
      assert.ok(hot.y + hot.h <= cards[0]!.y);
      const bath = cards.at(-1)!;
      assert.ok(heat.y >= bath.y && heat.y + heat.h <= bath.y + bath.h && heat.x >= bath.x && heat.x + heat.w <= bath.x + bath.w);
      assert.ok(refresh.y >= bath.y + bath.h);
    });

    it(`asks before giving a command, alone on the ${name} screen`, () => {
      const items = layout(screen, { at: '15:07', rows: WITH, button: HOT, asking: HEAT, busy: false }, measure);
      assert.deepEqual(items.map((i) => (i.kind === 'button' ? i.press : i.kind)), ['text', 'confirm', 'cancel']);
      assert.deepEqual(texts(items), ['Scaldo il bagno per 30 minuti?']);
      assert.deepEqual(buttons(items).map((b) => b.text), ['Scalda', 'Annulla']);
      for (const i of items) {
        assert.ok(i.y >= 0 && i.y + i.h <= screen.height, 'no scrolling');
        if (screen.round) assert.ok(fits(screen, i), JSON.stringify(i));
      }
      for (let n = 1; n < items.length; n++) assert.ok(items[n]!.y >= items[n - 1]!.y + items[n - 1]!.h);
    });
  }

  it('keeps a command that cannot be given in its place, grey and without effect, with the reason below', () => {
    const plain = layout(ROUND, { rows: WITH, button: HOT, busy: false }, measure);
    const rows = [...ROWS, { ...WITH.at(-1)!, button: { ...HEAT, off: 'Bagno già ai 19,5 °C impostati' } }];
    const view = { rows, button: { ...HOT, off: 'Il tubo è già caldo: 34,6 °C' }, busy: false };
    const grey = layout(ROUND, view, measure);
    assert.deepEqual(buttons(grey).map((b) => [b.text, b.press, b.button]), [['Acqua calda adesso', 'none', undefined], ['Scalda 30 min', 'none', undefined], ['Aggiorna', 'refresh', undefined]]);
    assert.ok(buttons(grey)[0]!.color !== buttons(plain)[0]!.color && buttons(grey)[0]!.color === buttons(grey)[0]!.pressed);
    for (const why of ['Il tubo è già caldo: 34,6 °C', 'Bagno già ai 19,5 °C impostati']) {
      const at = grey.findIndex((i) => i.kind === 'text' && i.text === why);
      const before = grey[at - 1]!;
      assert.ok(before.kind === 'button' && before.press === 'none' && grey[at]!.y >= before.y + before.h, why);
    }
    const card = grey.filter((i) => i.kind === 'card').at(-1)!;
    const why = grey.find((i) => i.kind === 'text' && i.text.startsWith('Bagno già'))!;
    assert.ok(why.y + why.h <= card.y + card.h, 'inside the card');
    // The outcome of a refused command already says it.
    assert.equal(texts(layout(ROUND, { ...view, message: 'Il tubo è già caldo: 34,6 °C' }, measure)).filter((t) => t.startsWith('Il tubo')).length, 1);
  });

  it('colours the outcome by how it went, and a stop apart from a start', () => {
    const color = (tone?: string) => {
      const m = layout(ROUND, { rows: ROWS, message: 'Pompa accesa', tone, busy: false }, measure).find((i) => i.kind === 'text' && i.text === 'Pompa accesa')!;
      return m.kind === 'text' ? m.color : null;
    };
    assert.notEqual(color('on'), color());
    const of = (tone: string) => buttons(layout(ROUND, { rows: ROWS, button: { ...HOT, tone }, busy: false }, measure))[0]!.color;
    assert.equal(new Set(['go', 'stop', 'plain'].map(of)).size, 3);
    assert.equal(of('from a newer server'), of('plain'));
  });

  const quick = (command: string, label: string, tone = 'plain', off?: string) => ({ command, label, tone, quick: true, ...(off ? { off } : {}) });
  const SHUTTER = { title: 'Portafinestra camera', detail: 'ultimo: chiudi, 18:12', tone: 'off', buttons: [quick('s:1:open', 'Apri'), quick('s:1:stop', 'Ferma', 'stop'), quick('s:1:close', 'Chiudi')] };
  const LAMP = { title: 'Soggiorno', detail: 'tutte spente', tone: 'off', buttons: [quick('r:1:on', 'Accendi', 'go')] };

  for (const [name, screen] of [['round', ROUND], ['square', SQUARE]] as const) {
    it(`puts the buttons of a row side by side in its card, on the ${name} screen`, () => {
      const items = layout(screen, { at: '18:12', title: 'Persiane', place: { at: 2, of: 3 }, rows: [SHUTTER, LAMP], busy: false }, measure);
      const [open, halt, close, on] = buttons(items) as [Item, Item, Item, Item];
      assert.deepEqual(buttons(items).map((b) => b.text), ['Apri', 'Ferma', 'Chiudi', 'Accendi', 'Aggiorna']);
      assert.ok(open.y === halt.y && halt.y === close.y && open.x + open.w < halt.x && halt.x + halt.w < close.x);
      for (const b of buttons(items)) assert.ok(b.text.length * b.size * 0.55 <= b.w, `${b.text}: on one line`);
      const cards = items.filter((i) => i.kind === 'card');
      assert.equal(cards.length, 2);
      for (const [b, card] of [[open, cards[0]!], [close, cards[0]!], [on, cards[1]!]] as const) assert.ok(b.x >= card.x && b.x + b.w <= card.x + card.w && b.y >= card.y && b.y + b.h <= card.y + card.h);
      assert.ok(texts(items).includes('Persiane · 18:12'));
      // One dot for each screen, the third lit, inside the round edge.
      const dots = items.flatMap((i) => (i.kind === 'dot' ? [i] : []));
      assert.equal(dots.length, 3);
      assert.ok(dots[0]!.color === dots[1]!.color && dots[1]!.color !== dots[2]!.color);
      if (screen.round) for (const d of dots) assert.ok(fits(screen, d));
    });
  }

  it('shows a quick command on its way in its own button, and leaves the others', () => {
    const items = buttons(layout(ROUND, { rows: [SHUTTER], pending: ['s:1:close'], busy: false }, measure));
    assert.deepEqual(items.map((b) => [b.text, b.press]), [['Apri', 'command'], ['Ferma', 'command'], ['…', 'command'], ['Aggiorna', 'refresh']]);
    const most = buttons(layout(ROUND, { rows: [{ ...LAMP, buttons: [quick('r:1:75', '−'), quick('r:1:100', '+', 'plain', 'Già al massimo')] }], busy: false }, measure));
    assert.deepEqual(most.slice(0, 2).map((b) => b.press), ['command', 'none']);
  });

  it('shows no dots for a home with one screen', () => {
    for (const place of [undefined, { at: 0, of: 1 }]) assert.ok(!layout(ROUND, { rows: ROWS, place, busy: false }, measure).some((i) => i.kind === 'dot'));
  });

  it('offers no command without the home on the screen', () => {
    assert.deepEqual(buttons(layout(ROUND, { button: HOT, busy: false }, measure)).map((b) => b.press), ['refresh']);
  });
});
