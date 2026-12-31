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

  const ACTION = { label: 'Acqua calda adesso', confirm: 'Accendo la pompa del ricircolo?' };
  const buttons = (items: Item[]) => items.filter((i) => i.kind === 'button');

  for (const [name, screen] of [['round', ROUND], ['square', SQUARE]] as const) {
    it(`offers the command at the top of the ${name} screen, and asks before giving it`, () => {
      const home = layout(screen, { at: '15:07', rows: ROWS, action: ACTION, busy: false }, measure);
      const ask = buttons(home)[0]!;
      assert.deepEqual([ask.press, ask.text], ['ask', 'Acqua calda adesso']);
      assert.ok(measure(ask.text, ask.size, ask.w) <= ask.h && ask.text.length * ask.size * 0.55 <= ask.w, 'on one line');
      const firstCard = home.find((i) => i.kind === 'card')!;
      assert.ok(ask.y + ask.h <= firstCard.y);

      const items = layout(screen, { at: '15:07', rows: ROWS, action: ACTION, asking: true, busy: false }, measure);
      assert.deepEqual(items.map((i) => (i.kind === 'button' ? i.press : i.kind)), ['text', 'confirm', 'cancel']);
      for (const i of [ask, ...items]) if (screen.round) assert.ok(fits(screen, i), JSON.stringify(i));
      for (const i of items) assert.ok(i.y >= 0 && i.y + i.h <= screen.height, 'no scrolling');
      for (let n = 1; n < items.length; n++) assert.ok(items[n]!.y >= items[n - 1]!.y + items[n - 1]!.h);
      const confirm = items[1]!;
      assert.ok(confirm.y >= ask.y + ask.h, 'a double touch does not confirm');
    });
  }

  it('says why not in place of the button, unless a message is there', () => {
    const off = { ...ACTION, off: 'La pompa è già accesa' };
    const view = { at: '15:07', rows: ROWS, action: off, busy: false };
    const texts = (items: Item[]) => items.flatMap((i) => (i.kind === 'text' ? [i.text] : []));
    const plain = layout(ROUND, view, measure);
    assert.deepEqual(buttons(plain).map((b) => b.press), ['refresh']);
    assert.ok(texts(plain).includes(off.off));
    const told = layout(ROUND, { ...view, message: 'Pompa accesa: acqua calda in 2–4 minuti', tone: 'on' }, measure);
    assert.ok(!texts(told).includes(off.off));
    const message = told.find((i) => i.kind === 'text' && i.text.startsWith('Pompa accesa'))!;
    const warning = layout(ROUND, { ...view, message: 'Pompa accesa' }, measure).find((i) => i.kind === 'text' && i.text.startsWith('Pompa accesa'))!;
    assert.ok(message.kind === 'text' && warning.kind === 'text' && message.color !== warning.color);
  });

  it('offers no command without the home on the screen', () => {
    assert.deepEqual(buttons(layout(ROUND, { action: ACTION, busy: false }, measure)).map((b) => b.press), ['refresh']);
  });
});
