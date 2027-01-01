// @ts-check
/**
 * One-way messages to the phone and back, for the app's services. The messaging library needs timers, and a
 * service has none; so its "call" messages are written here by hand, and on the phone the library reads them.
 * Pure: bytes in and out (phone.js sends them).
 *
 * A frame is a 16-byte header and its payload. The Zepp app answers a handshake with the port of our side
 * service. A call's payload is a 66-byte header and JSON.
 */

/** As in app.json. */
export const APP_ID = 24817
const WATCH_PORT = 20
const FRAME = { handshake: 1, data: 4 }
const CALL = 3
const JSON_CONTENT = 2
const HEADER = 16
const CALL_HEADER = 66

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

/** @param {number} port @param {number} id Different for each message. @param {object} message Plain ASCII. */
export function callFrame(port, id, message) {
  const json = JSON.stringify(message)
  const payload = new Uint8Array(CALL_HEADER + json.length)
  const view = new DataView(payload.buffer)
  view.setUint32(0, id, true)
  view.setUint32(8, id, true)
  view.setUint32(16, json.length, true)
  view.setUint32(20, json.length, true)
  view.setUint8(24, CALL)
  // The last piece, and the only one.
  view.setUint8(25, 1)
  view.setUint8(54, JSON_CONTENT)
  for (let i = 0; i < json.length; i++) payload[CALL_HEADER + i] = json.charCodeAt(i) & 0xff
  return frame(FRAME.data, port, payload)
}

/**
 * What arrived: the port to write to, a call in one piece, or null for the rest (answers to the page).
 * @param {ArrayBuffer} buffer
 * @returns {{ port: number } | { call: any } | null}
 */
export function read(buffer) {
  if (buffer.byteLength < HEADER) return null
  const view = new DataView(buffer)
  const type = view.getUint16(2, true)
  if (type === FRAME.handshake) return { port: view.getUint16(6, true) }
  if (type !== FRAME.data || buffer.byteLength < HEADER + CALL_HEADER) return null
  const payload = new DataView(buffer, HEADER)
  const length = payload.getUint32(20, true)
  if (payload.getUint8(24) !== CALL || payload.getUint32(16, true) !== length || payload.byteLength !== CALL_HEADER + length) return null
  let json = ''
  for (let i = 0; i < length; i++) json += String.fromCharCode(payload.getUint8(CALL_HEADER + i))
  try {
    return { call: JSON.parse(json) }
  } catch {
    return null
  }
}

/** Accents and all in ASCII: a service has no decoder for more. @param {unknown} value */
export const pack = (value) => encodeURIComponent(JSON.stringify(value))
/** @param {string} text */
export const unpack = (text) => JSON.parse(decodeURIComponent(text))
