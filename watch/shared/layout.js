// @ts-check
/**
 * Where everything goes on the screen, in device pixels: pure, so that the root tests can check that
 * nothing is cut by a round screen. The page (page/index.js) turns each item into a widget.
 */

/** @typedef {{ width: number, height: number, round: boolean }} Screen */
/** @typedef {(text: string, size: number, width: number) => number} Measure Height of a text wrapped in `width`. */
/** @typedef {{ x: number, y: number, w: number, h: number }} Box */
/** @typedef {Box & { kind: 'text', text: string, size: number, color: number }} TextItem */
/** @typedef {Box & { kind: 'card', radius: number, color: number }} CardItem */
/** @typedef {Box & { kind: 'button', text: string, size: number, radius: number }} ButtonItem */
/** @typedef {Box & { kind: 'end' }} EndItem An empty line that keeps the last item off the edge. */
/** @typedef {TextItem | CardItem | ButtonItem | EndItem} Item */
/** @typedef {import('./link.js').Row} Row */
/** @typedef {{ at?: string | undefined, rows?: Row[] | undefined, message?: string | undefined, busy: boolean }} View */

export const COLORS = { background: 0x000000, card: 0x1b242c, soft: 0xb4c2cc, strong: 0xf2f6fa, button: 0x26425a, pressed: 0x3a5f80 }
/** @type {Record<string, number>} */
const TONES = { on: 0x7ae4bb, off: COLORS.strong, warn: 0xffc857, bad: 0xff8f85 }

/**
 * @param {Screen} screen
 * @param {View} view
 * @param {Measure} measure
 * @returns {Item[]}
 */
export function layout(screen, view, measure) {
  const { width, height, round } = screen
  const unit = width / 466
  /** @param {number} n */
  const px = (n) => Math.round(n * unit)
  /** @type {Item[]} */
  const items = []
  /** @param {number} w */
  const centred = (w) => ({ x: Math.round((width - w) / 2), w })

  const side = centred(Math.round(width * (round ? 0.8 : 0.92)))
  const pad = px(14)
  const inner = { x: side.x + pad, w: side.w - 2 * pad }

  let y = Math.round(height * (round ? 0.085 : 0.05))
  items.push({ kind: 'text', ...centred(Math.round(width * 0.54)), y, h: px(38), text: view.at ? `Casa · ${view.at}` : 'Casa', size: px(28), color: COLORS.soft })
  y += px(38) + px(12)

  if (view.message) {
    const size = px(26)
    // Alone it stands in the middle of the screen; above the rows it is a line under the title.
    const box = view.rows ? centred(Math.round(width * 0.66)) : inner
    const h = Math.max(px(34), measure(view.message, size, box.w))
    if (!view.rows) y = Math.max(y, Math.round(height * 0.42 - h / 2))
    items.push({ kind: 'text', ...box, y, h, text: view.message, size, color: view.rows ? TONES['warn'] ?? COLORS.soft : COLORS.strong })
    y += h + px(14)
  }

  for (const row of view.rows ?? []) {
    const top = y
    /** @type {TextItem[]} */
    const texts = []
    /** @param {string} text @param {number} size @param {number} color @param {number} least */
    const line = (text, size, color, least) => {
      const h = Math.max(least, measure(text, size, inner.w))
      texts.push({ kind: 'text', ...inner, y, h, text, size, color })
      y += h
    }
    y += px(12)
    line(row.label, px(24), COLORS.soft, px(32))
    line(row.value, px(42), TONES[row.tone] ?? COLORS.strong, px(54))
    if (row.detail) line(row.detail, px(24), COLORS.soft, px(32))
    y += px(12)
    items.push({ kind: 'card', ...side, y: top, h: y - top, radius: px(26), color: COLORS.card }, ...texts)
    y += px(10)
  }

  y += px(8)
  const button = px(76)
  items.push({ kind: 'button', ...centred(Math.round(width * 0.56)), y, h: button, text: view.busy ? 'Leggo…' : 'Aggiorna', size: px(28), radius: Math.round(button / 2) })
  y += button
  items.push({ kind: 'end', x: 0, y, w: width, h: Math.round(height * (round ? 0.14 : 0.05)) })
  return items
}
