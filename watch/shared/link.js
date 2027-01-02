// @ts-check
/**
 * The link code typed once in the app's settings on the phone: "https://host id secret", the
 * dashboard's address and the Cloudflare Access service token of the watch. It is never in the code:
 * the package goes through Zepp's servers when it is installed.
 */

/** @typedef {{ url: string, host: string, id: string, secret: string }} Link */

/**
 * @param {unknown} text
 * @returns {Link | null} null when the code is missing or not one
 */
export function parseLink(text) {
  if (typeof text !== 'string') return null
  const parts = text.trim().split(/\s+/)
  if (parts.length !== 3) return null
  const [address, id, secret] = /** @type {[string, string, string]} */ (parts)
  // https only: the token travels in the headers.
  const m = /^https:\/\/([a-z0-9.-]+(?::\d+)?)\/?$/i.exec(address)
  if (!m || !/^[\w-]+\.access$/.test(id) || !/^[\w-]{20,}$/.test(secret)) return null
  const host = /** @type {string} */ (m[1])
  return { url: `https://${host}/api/watch`, host, id, secret }
}

/**
 * Reads a screen (the home's, unless told), or gives a command: one the server offered with a button, sent
 * back as it came.
 * @param {Link} link
 * @param {string} [command]
 * @param {string} [screen]
 * @param {boolean} [auto] The screen asks by itself: nobody has pressed.
 */
export function requestOf(link, command, screen, auto) {
  const headers = { 'CF-Access-Client-Id': link.id, 'CF-Access-Client-Secret': link.secret }
  if (!command) return { url: screen ? `${link.url}?screen=${encodeURIComponent(screen)}${auto ? '&auto=1' : ''}` : link.url, method: 'GET', headers }
  return { url: link.url, method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ command }) }
}

/**
 * A command on offer, described in src/web/watch.ts: `confirm` is asked first, `off` says why not now; with
 * `quick` the screen stays as it is while the command goes, and after `holdMs` it can be pressed again.
 * @typedef {{ command: string, label: string, tone: string, confirm?: string, yes?: string, busy?: string, quick?: boolean, holdMs?: number, off?: string }} Button
 */
/** Either a label and its value, or a title with its buttons side by side. @typedef {{ label?: string, value?: string, title?: string, detail?: string, tone: string, button?: Button, buttons?: Button[] }} Row */
/** @typedef {{ done: boolean, message: string }} Outcome How a command went. */
/** @typedef {import('./notices.js').Notice} Notice */
/** `checkSec`: when to look again for a `notice`; absent when this home never asks. `again`: in how many seconds the screen asks by itself; `waiting`: for something slow, whose end is worth a vibration. @typedef {{ at: string, rows: Row[], title?: string, screen?: string, screens?: string[], button?: Button, outcome?: Outcome, notice?: Notice, checkSec?: number, again?: number, waiting?: boolean, error?: undefined } | { error: string }} Answer */

/**
 * What the watch gets of the server's response: its rows, or one line that says what to do.
 * @param {{ status?: number, body?: unknown }} res
 * @returns {Answer}
 */
export function answerOf(res) {
  const { status } = res
  if (status === 401 || status === 403) return { error: 'Accesso rifiutato: controlla il codice sul telefono' }
  if (typeof status === 'number' && status >= 500) return { error: 'Il Raspberry Pi non risponde' }
  let body = res.body
  // Depending on the phone the body comes parsed or as text.
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {
      // A page instead of data: Cloudflare's login, the token was not accepted.
      return { error: 'Accesso rifiutato: controlla il codice sul telefono' }
    }
  }
  const data = /** @type {{ v?: unknown, at?: unknown, rows?: unknown, title?: string, screen?: string, screens?: string[], button?: Button, outcome?: Outcome, notice?: Notice, checkSec?: number, again?: number, waiting?: boolean } | null | undefined} */ (body)
  if (!data || !Array.isArray(data.rows)) return { error: 'Risposta non valida' }
  if (data.v !== 1) return { error: "Aggiorna l'app dell'orologio" }
  /** @type {Answer} */
  const answer = { at: String(data.at), rows: data.rows }
  if (data.title) answer.title = data.title
  if (data.screen) answer.screen = data.screen
  if (data.screens) answer.screens = data.screens
  if (data.button) answer.button = data.button
  if (data.outcome) answer.outcome = data.outcome
  if (data.notice) answer.notice = data.notice
  if (data.checkSec !== undefined) answer.checkSec = data.checkSec
  if (data.again !== undefined) answer.again = data.again
  if (data.waiting) answer.waiting = true
  return answer
}
