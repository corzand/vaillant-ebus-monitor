import * as ble from '@zos/ble'
import { callFrame, handshake, read } from './messages'

const send = (buffer) => ble.send(buffer, buffer.byteLength)

/** For the services: one message to the phone as soon as it answers, and what it calls back. */
export function tellPhone(message, onCall) {
  // Once: another part of the app may shake hands too, and an answer must not go twice.
  let sent = false
  ble.createConnect((_index, data) => {
    const arrived = read(data)
    if (!arrived) return
    if ('port' in arrived) {
      if (sent) return
      sent = true
      send(callFrame(arrived.port, Math.floor(Math.random() * 0xffffffff), message))
    } else if (onCall) onCall(arrived.call)
  })
  send(handshake())
}
