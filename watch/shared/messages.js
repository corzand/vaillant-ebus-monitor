// @ts-check
/**
 * The messages between watch and phone. On the phone the messaging library (@zeppos/zml) reads and writes them;
 * on the watch they are made here by hand, because there it connects only once, when the app opens, and hears
 * nothing more as soon as a service of the app connects too. Pure: bytes in and out (request.js, phone.js).
 *
 * A frame is a 16-byte header and its payload. The Zepp app answers a handshake with the port of our side
 * service. The payload of a message is a 66-byte header and JSON.
 */

/** As in app.json. */
export const APP_ID = 24817
const WATCH_PORT = 20
const FRAME = { handshake: 1, data: 4 }
/** A request has an answer, with its id; a call has none. */
const KIND = { request: 1, answer: 2, call: 3 }
const JSON_CONTENT = 2
/** How the library on the phone marks its requests and answers. */
const RPC = 'hmrpcv1'
const HEADER = 16
const MESSAGE_HEADER = 66

/** @param {number} type @param {number} port @param {ArrayLike<number>} payload */
function frame(type, port, payload) {
  const buffer = new ArrayBuffer(HEADER + payload.length)
  const view = new DataView(buffer)
  view.setUint8(0, 1)
  view.setUint8(1, 1)
  view.setUint16(2, type, true)
  view.setUint16(4, WATCH_PORT, true)
  view.setUint16(6, port, true)
  view.setUint32(8, APP_ID, true)
  new Uint8Array(buffer).set(payload, HEADER)
  return buffer
}

export const handshake = () => frame(FRAME.handshake, 0, [APP_ID & 0xff])

/** @param {number} kind @param {number} port @param {number} id @param {object} message */
function messageFrame(kind, port, id, message) {
  const json = JSON.stringify(message)
  const payload = new Uint8Array(MESSAGE_HEADER + json.length)
  const view = new DataView(payload.buffer)
  view.setUint32(0, id, true)
  view.setUint32(8, id, true)
  view.setUint32(16, json.length, true)
  view.setUint32(20, json.length, true)
  view.setUint8(24, kind)
  // The last piece, and the only one.
  view.setUint8(25, 1)
  view.setUint8(54, JSON_CONTENT)
  // What the answer should be.
  view.setUint8(55, kind === KIND.request ? JSON_CONTENT : 0)
  for (let i = 0; i < json.length; i++) payload[MESSAGE_HEADER + i] = json.charCodeAt(i) & 0xff
  return frame(FRAME.data, port, payload)
}

/** @param {number} port @param {number} id Different for each message. @param {object} message Plain ASCII. */
export const callFrame = (port, id, message) => messageFrame(KIND.call, port, id, message)
/** @param {number} port @param {number} id Different for each message. @param {object} message Plain ASCII. */
export const requestFrame = (port, id, message) => messageFrame(KIND.request, port, id, { jsonrpc: RPC, ...message })

export const newId = () => Math.floor(Math.random() * 0xffffffff)

/** A long answer comes in more pieces. @typedef {{ id: number, at: number, last: boolean, total: number, bytes: Uint8Array }} Piece */

/**
 * What arrived: the port to write to, a call in one piece, a piece of an answer, or null for the rest.
 * @param {ArrayBuffer} buffer
 * @returns {{ port: number } | { call: any } | { piece: Piece } | null}
 */
export function read(buffer) {
  if (buffer.byteLength < HEADER) return null
  const view = new DataView(buffer)
  const type = view.getUint16(2, true)
  if (type === FRAME.handshake) return { port: view.getUint16(6, true) }
  if (type !== FRAME.data || buffer.byteLength < HEADER + MESSAGE_HEADER) return null
  const payload = new DataView(buffer, HEADER)
  const total = payload.getUint32(16, true)
  const length = payload.getUint32(20, true)
  if (payload.byteLength !== MESSAGE_HEADER + length) return null
  const bytes = new Uint8Array(buffer, HEADER + MESSAGE_HEADER)
  const kind = payload.getUint8(24)
  if (kind === KIND.answer) return { piece: { id: payload.getUint32(0, true), at: payload.getUint32(12, true), last: payload.getUint8(25) === 1, total, bytes } }
  if (kind !== KIND.call || total !== length) return null
  const call = parsed([bytes])
  return call ? { call } : null
}

/** @param {Uint8Array[]} parts Of one JSON text in UTF-8: the watch has no decoder of its own. */
function parsed(parts) {
  let text = ''
  for (const part of parts) for (const byte of part) text += byte < 0x80 && byte !== 0x25 ? String.fromCharCode(byte) : `%${byte.toString(16)}`
  try {
    return JSON.parse(decodeURIComponent(text))
  } catch {
    return null
  }
}

/**
 * Puts a piece with the others of the same answer.
 * @param {Piece[]} pieces Those that came before, by their place.
 * @param {Piece} piece
 * @returns {{ result: any } | null} The answer, when it is all there.
 */
export function join(pieces, piece) {
  pieces[piece.at] = piece
  const end = pieces.findIndex((one) => one?.last)
  if (end < 0) return null
  const parts = []
  for (let i = 0; i <= end; i++) {
    const one = pieces[i]
    if (!one) return null
    parts.push(one.bytes)
  }
  if (parts.reduce((sum, bytes) => sum + bytes.length, 0) !== piece.total) return null
  const answer = parsed(parts)
  return answer?.jsonrpc === RPC && answer.result ? { result: answer.result } : null
}

/** Accents and all in ASCII: a service has no decoder for more. @param {unknown} value */
export const pack = (value) => encodeURIComponent(JSON.stringify(value))
/** @param {string} text */
export const unpack = (text) => JSON.parse(decodeURIComponent(text))
