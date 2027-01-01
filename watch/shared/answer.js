import { tellPhone } from './phone'

/**
 * An answer from the notification. Its service lives 600 ms: it hands the answer to the phone, which takes it
 * home and tells how it went (app-side/index.js).
 */
export function answer(command) {
  try {
    tellPhone({ method: 'notice.answer', command })
  } catch (error) {
    console.log('answer not sent', error)
  }
}
