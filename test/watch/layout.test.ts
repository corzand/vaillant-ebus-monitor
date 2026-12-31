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

  it('says on the button that it is reading', () => {
    const button = (busy: boolean) => layout(ROUND, { busy }, measure).find((i) => i.kind === 'button')!;
    assert.deepEqual([button(true).text, button(false).text], ['Leggo…', 'Aggiorna']);
  });
});
