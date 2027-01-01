import { cancel, notify } from '@zos/notification'
import { Time } from '@zos/sensor'
import { changes, nextLook } from '../shared/notices'
import { unpack } from '../shared/messages'
import { tellPhone } from '../shared/phone'

/**
 * Runs with the app closed, once the user turned the notifications on (page/index.js). It asks the phone, and
 * the phone asks home, when home said that a question may be there: a few times a day, more often only while
 * one waits. It has no timers: the watch's clock wakes it each minute.
 */
const state = { time: null, look: 0, asked: '', said: '', shown: 0 }

const ANSWERS = [
  { text: 'Siamo in casa', file: 'app-service/home' },
  { text: 'Siamo fuori', file: 'app-service/out' },
]

function onNews(news) {
  if (news.checkSec !== undefined) state.look = nextLook(Date.now(), news.checkSec)
  const { ask, say, withdraw } = changes(state, news)
  if (withdraw) {
    if (state.shown) cancel(state.shown)
    state.asked = ''
    state.shown = 0
  }
  if (ask) {
    state.shown = notify({ title: ask.title, content: ask.text, actions: ANSWERS })
    // Refused by the watch: tried again at the next look.
    if (state.shown) state.asked = ask.id
  }
  if (say) {
    state.said = say.id
    notify({ title: say.title, content: say.text, actions: [] })
  }
}

function look() {
  if (Date.now() < state.look) return
  // Until the phone answers.
  state.look = nextLook(Date.now())
  try {
    tellPhone({ method: 'notice.look' }, (call) => {
      if (call.method === 'notice.news') onNews(unpack(call.news))
    })
  } catch (error) {
    console.log('phone not reached', error)
  }
}

AppService({
  onInit() {
    state.time = new Time()
    // The first look is at the next minute: it starts while the page is talking to the phone.
    state.time.onPerMinute(look)
  },
})
