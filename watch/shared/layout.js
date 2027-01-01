// @ts-check
/**
 * Where everything goes on the screen, in device pixels: pure, so that the root tests can check that
 * nothing is cut by a round screen. The page (page/index.js) turns each item into a widget.
 */

/** @typedef {{ width: number, height: number, round: boolean }} Screen */
/** @typedef {(text: string, size: number, width: number) => number} Measure Height of a text wrapped in `width`. */
/** @typedef {{ x: number, y: number, w: number, h: number }} Box */
/** @typedef {Box & { kind: 'text', text: string, size: number, color: number }} TextItem */
/** `dot`: one for each screen, at the top. @typedef {Box & { kind: 'card' | 'dot', radius: number, color: number }} CardItem */
/** @typedef {import('./link.js').Button} Button */
/**
 * What a button does (page/index.js): `command` gives `button`, asking first when it says so; `none`: grey, nothing.
 * @typedef {'refresh' | 'command' | 'confirm' | 'cancel' | 'notices' | 'none'} Press
 */
/** @typedef {Box & { kind: 'button', press: Press, button?: Button, text: string, size: number, radius: number, textColor: number, color: number, pressed: number }} ButtonItem */
/** @typedef {Box & { kind: 'end' }} EndItem An empty line that keeps the last item off the edge. */
/** @typedef {TextItem | CardItem | ButtonItem | EndItem} Item */
/** @typedef {import('./link.js').Row} Row */
/**
 * `button` stands above the rows; `message` has a `tone` (default: a warning); `asking`: the command to
 * confirm, alone on the screen; `notices`: whether the notifications are on, undefined where there are none;
 * `place`: which of how many screens this is; `pending`: the quick commands on their way.
 * @typedef {{ title?: string | undefined, place?: { at: number, of: number } | undefined, pending?: string[], at?: string | undefined, rows?: Row[] | undefined, button?: Button | undefined, message?: string | undefined, tone?: string | undefined, asking?: Button | null, notices?: boolean | undefined, busy: boolean }} View
 */

export const COLORS = { background: 0x000000, card: 0x1b242c, soft: 0xb4c2cc, strong: 0xf2f6fa, faint: 0x8796a1, dim: 0x4a565f }
/** Each tone of a command: at rest and while pressed. An unknown one is plain. */
const PLAIN = { color: 0x26425a, pressed: 0x3a5f80 }
/** @type {Record<string, { color: number, pressed: number }>} */
const BUTTONS = { go: { color: 0x1f6b4f, pressed: 0x2c9069 }, stop: { color: 0x7d2f2b, pressed: 0xa5443e }, plain: PLAIN }
const GREY = { color: 0x2a3238, pressed: 0x2a3238 }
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
  /** @param {Press} press @param {string} text @param {number} y @param {number} share @returns {ButtonItem} */
  const button = (press, text, y, share) => {
    const h = px(76)
    return { kind: 'button', press, ...centred(Math.round(width * share)), y, h, text, size: px(28), radius: Math.round(h / 2), textColor: COLORS.strong, ...PLAIN }
  }
  /** A command: its button, grey when it cannot be given. @param {Button} b @param {number} y @param {number} share @returns {ButtonItem} */
  const command = (b, y, share) =>
    b.off ? { ...button('none', b.label, y, share), ...GREY, textColor: COLORS.faint } : { ...button('command', b.label, y, share), ...(BUTTONS[b.tone] ?? PLAIN), button: b }

  if (view.asking) {
    // Nothing else on the screen. Its button may come up right under the finger: the page lets a moment pass.
    const size = px(32)
    const box = centred(Math.round(width * 0.7))
    const h = measure(view.asking.confirm ?? '', size, box.w)
    const first = Math.round(height * 0.5)
    return [
      { kind: 'text', ...box, y: Math.round(first - px(28) - h), h, text: view.asking.confirm ?? '', size, color: COLORS.strong },
      { ...button('confirm', view.asking.yes ?? 'Sì', first, 0.56), ...(BUTTONS[view.asking.tone] ?? PLAIN) },
      button('cancel', 'Annulla', first + px(76) + px(14), 0.56),
    ]
  }

  if (view.place && view.place.of > 1) {
    const dot = px(10)
    const gap = px(10)
    let x = Math.round((width - view.place.of * dot - (view.place.of - 1) * gap) / 2)
    for (let i = 0; i < view.place.of; i++) {
      items.push({ kind: 'dot', x, y: px(18), w: dot, h: dot, radius: Math.round(dot / 2), color: i === view.place.at ? COLORS.strong : COLORS.dim })
      x += dot + gap
    }
  }

  const pad = px(14)
  const inner = { x: side.x + pad, w: side.w - 2 * pad }

  let y = Math.round(height * (round ? 0.085 : 0.05))
  items.push({ kind: 'text', ...centred(Math.round(width * 0.54)), y, h: px(38), text: view.at ? `${view.title ?? 'Casa'} · ${view.at}` : view.title ?? 'Casa', size: px(28), color: COLORS.soft })
  y += px(38) + px(12)

  if (view.message) {
    const size = px(26)
    // Alone it stands in the middle of the screen; above the rows it is a line under the title.
    const box = view.rows ? centred(Math.round(width * 0.66)) : inner
    const h = Math.max(px(34), measure(view.message, size, box.w))
    if (!view.rows) y = Math.max(y, Math.round(height * 0.42 - h / 2))
    items.push({ kind: 'text', ...box, y, h, text: view.message, size, color: view.rows ? TONES[view.tone ?? 'warn'] ?? COLORS.soft : COLORS.strong })
    y += h + px(14)
  }

  if (view.rows && view.button) {
    items.push(command(view.button, y, 0.72))
    y += px(76)
    // The outcome of a refused command says the same.
    if (view.button.off && view.button.off !== view.message) {
      const size = px(24)
      const box = centred(Math.round(width * 0.7))
      const h = Math.max(px(32), measure(view.button.off, size, box.w))
      items.push({ kind: 'text', ...box, y: y + px(4), h, text: view.button.off, size, color: COLORS.soft })
      y += px(4) + h
    }
    y += px(14)
  }

  for (const row of view.rows ?? []) {
    const top = y
    /** @type {(TextItem | ButtonItem)[]} */
    const inside = []
    /** @param {string} text @param {number} size @param {number} color @param {number} least */
    const line = (text, size, color, least) => {
      const h = Math.max(least, measure(text, size, inner.w))
      inside.push({ kind: 'text', ...inner, y, h, text, size, color })
      y += h
    }
    y += px(12)
    if (row.title) line(row.title, px(30), TONES[row.tone] ?? COLORS.strong, px(40))
    else {
      line(row.label ?? '', px(24), COLORS.soft, px(32))
      line(row.value ?? '', px(42), TONES[row.tone] ?? COLORS.strong, px(54))
    }
    if (row.detail) line(row.detail, px(24), COLORS.soft, px(32))
    if (row.button) {
      y += px(8)
      inside.push(command(row.button, y, 0.56))
      y += px(76)
      if (row.button.off) line(row.button.off, px(24), COLORS.soft, px(32))
    }
    if (row.buttons && row.buttons.length > 0) {
      y += px(8)
      const gap = px(8)
      const n = row.buttons.length
      // Alone it is as wide as the other buttons; together they share the card.
      const w = n === 1 ? Math.round(width * 0.56) : Math.floor((inner.w - (n - 1) * gap) / n)
      let x = n === 1 ? Math.round((width - w) / 2) : inner.x
      for (const b of row.buttons) {
        const sent = view.pending?.includes(b.command)
        inside.push({ ...command(b, y, 0.56), x, w, size: px(n === 1 ? 28 : 26), ...(sent ? { text: '…' } : {}) })
        x += w + gap
      }
      y += px(76)
    }
    y += px(12)
    items.push({ kind: 'card', ...side, y: top, h: y - top, radius: px(26), color: COLORS.card }, ...inside)
    y += px(10)
  }

  y += px(8)
  items.push(button('refresh', view.busy ? 'Attendi…' : 'Aggiorna', y, 0.56))
  y += px(76)
  if (view.notices !== undefined) {
    y += px(14)
    items.push(button('notices', view.notices ? 'Spegni notifiche' : 'Attiva notifiche', y, 0.64))
    y += px(76)
  }
  items.push({ kind: 'end', x: 0, y, w: width, h: Math.round(height * (round ? 0.14 : 0.05)) })
  return items
}
