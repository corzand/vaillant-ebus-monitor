import * as ble from '@zos/ble'
import { clearTimeout, setTimeout } from '@zos/timer'
import { handshake, join, newId, read, requestFrame } from './messages'

/** The phone asks the Pi through the tunnel: a few seconds, more the first time. */
const TIMEOUT_MS = 20000
/** A silence this long, and the watch connects again. */
const AGAIN_MS = 5000

const waiting = new Set()

const send = (buffer) => ble.send(buffer, buffer.byteLength)

function connect() {
  // Every time, not once: only the last part of the app to connect hears the phone, and it may have been the
  // service of the notifications.
  ble.createConnect((_index, data) => {
    const arrived = read(data)
    if (!arrived) return
    for (const one of [...waiting]) {
      if ('port' in arrived) one.go(arrived.port)
      else if ('piece' in arrived) one.take(arrived.piece)
    }
  })
  send(handshake())
}

/**
 * For the page: one request to the phone, and its answer. Without one it fails, with `sent` in the error: false
 * when the phone never got it.
 * @param {{ method: string, params?: object }} message Plain ASCII.
 * @param {boolean} repeat Whether to ask again during a silence: only for what changes nothing at home.
 */
export function request(message, repeat) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    // The pieces that came, for each time it was sent: two answers are never mixed.
    const tries = new Map()
    let due = true
    let timer
    const one = {
      go(port) {
        if (!due) return
        due = false
        const id = newId()
        tries.set(id, [])
        send(requestFrame(port, id, message))
      },
      take(piece) {
        const pieces = tries.get(piece.id)
        const answer = pieces && join(pieces, piece)
        if (!answer) return
        one.end()
        resolve(answer.result)
      },
      end() {
        clearTimeout(timer)
        waiting.delete(one)
      },
    }
    const attempt = () => {
      if (Date.now() - started >= TIMEOUT_MS) {
        one.end()
        reject(Object.assign(new Error('no answer from the phone'), { sent: tries.size > 0 }))
        return
      }
      timer = setTimeout(attempt, AGAIN_MS)
      if (repeat) due = true
      try {
        connect()
      } catch (error) {
        console.log('phone not reached', error)
      }
    }
    waiting.add(one)
    attempt()
  })
}

/** When the page closes: whoever connects next is not disturbed. */
export function hangUp() {
  for (const one of [...waiting]) one.end()
}
