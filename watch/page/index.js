import { queryPermission, requestPermission } from '@zos/app'
import { getAllAppServices, start, stop } from '@zos/app-service'
import { getDeviceInfo, SCREEN_SHAPE_ROUND } from '@zos/device'
import { pauseDropWristScreenOff, resetDropWristScreenOff, resetPageBrightTime, setPageBrightTime } from '@zos/display'
import { GESTURE_LEFT, GESTURE_RIGHT, offGesture, onGesture } from '@zos/interaction'
import { scrollTo } from '@zos/page'
import { Vibrator, VIBRATOR_SCENE_NOTIFICATION } from '@zos/sensor'
import { localStorage } from '@zos/storage'
import { clearTimeout, setTimeout } from '@zos/timer'
import * as ui from '@zos/ui'
import { COLORS, layout } from '../shared/layout'
import { hangUp, request } from '../shared/request'

/** A confirmation takes no touch before this: the second of a double one would give the command. */
const CONFIRM_AFTER_MS = 700
const HOME = 'home'
/** The screen that takes some twenty seconds to open. */
const ALARM = 'alarm'
/** Until the first answer of a screen brings its own. */
const TITLES = { lights: 'Luci', shutters: 'Persiane', alarm: 'Allarme' }
/** A screen that asks by itself stops this long after the last touch: nobody may be looking. */
const LOOKING_MS = 90000
/** How long the screen stays lit after a touch. */
const LIT_MS = 60000
/** Who comes back to the app within this finds the alarm again: the watch closes an app soon after going dark. */
const BACK_MS = 180000
/** The service that shows home's questions with the app closed, and what the watch asks the user for it. */
const NOTICES = 'app-service/notices'
const PERMISSIONS = ['device:os.bg_service', 'device:os.notification']
const GRANTED = 2

const noticesRun = () => getAllAppServices().some((file) => file.includes('notices'))
/** Without the watch's storage the page works all the same. */
const stored = {
  read(key) {
    try {
      return localStorage.getItem(key)
    } catch {
      return undefined
    }
  },
  write(key, value) {
    try {
      localStorage.setItem(key, value)
    } catch {
      // Lost: the new start of the notices after the watch was switched off, and the way back to the alarm.
    }
  },
}
/** Whether the user wants the notices. */
const wanted = {
  read: () => stored.read('notices') === 'on',
  write: (on) => stored.write('notices', on ? 'on' : 'off'),
}

/** The alarm's screen, if it was the last one a moment ago; null otherwise. */
function screenToGoBackTo() {
  try {
    const back = JSON.parse(stored.read('back') || 'null')
    return back && Date.now() - back.at < BACK_MS && back.screens.includes(ALARM) ? back : null
  } catch {
    return null
  }
}

/** The wrist may be down: what was slow is over, well or not. */
function buzz() {
  try {
    new Vibrator().start({ mode: VIBRATOR_SCENE_NOTIFICATION })
  } catch {
    // The screen says it too.
  }
}

const measure = (text, size, width) => ui.getTextLayout(text, { text_size: size, text_width: width, wrapped: 1 }).height

function draw(item, onPress) {
  const { x, y, w, h } = item
  switch (item.kind) {
    case 'card':
    case 'dot':
      return ui.createWidget(ui.widget.FILL_RECT, { x, y, w, h, radius: item.radius, color: item.color })
    case 'button':
      return ui.createWidget(ui.widget.BUTTON, {
        x, y, w, h,
        radius: item.radius,
        text: item.text,
        text_size: item.size,
        color: item.textColor,
        normal_color: item.color,
        press_color: item.pressed,
        click_func: () => onPress(item),
      })
    case 'end':
      return ui.createWidget(ui.widget.FILL_RECT, { x, y, w, h, color: COLORS.background })
    default:
      return ui.createWidget(ui.widget.TEXT, {
        x, y, w, h,
        text: item.text,
        text_size: item.size,
        color: item.color,
        align_h: ui.align.CENTER_H,
        align_v: ui.align.CENTER_V,
        text_style: ui.text_style.WRAP,
      })
  }
}

Page({
  state: {},

  onInit() {
    // `homes`: the last answer for each screen; `turn`: which request is the latest, and was for a
    // screen; `pending`: the quick commands on their way, by screen; `again`: the timer of a screen that asks by
    // itself, and `touchedAt`: the last sign of a person.
    const back = screenToGoBackTo()
    Object.assign(this.state, { again: null, touchedAt: Date.now(), widgets: [], screen: back ? ALARM : HOME, screens: back ? back.screens : [HOME], homes: {}, turn: 0, shown: {}, pending: {}, message: '', tone: 'warn', asking: null, askedAt: 0, sending: null, reading: {}, gone: false })
  },

  build() {
    setPageBrightTime({ brightTime: LIT_MS })
    const { width, height, screenShape } = getDeviceInfo()
    this.state.size = { width, height, round: screenShape === SCREEN_SHAPE_ROUND }
    onGesture({ callback: (gesture) => this.swipe(gesture) })
    if (this.state.screen === ALARM) this.touched()
    this.refresh()
  },

  render() {
    const { screen, screens, homes, pending, message, tone, asking, sending, reading, size, widgets } = this.state
    const home = homes[screen]
    const place = { at: screens.indexOf(screen), of: screens.length }
    const busy = Boolean(sending || reading[screen])
    // While a slow command is on its way only its message is shown: nothing to press by mistake.
    const view = sending
      ? { message: sending.busy, busy }
      : { title: home?.title ?? TITLES[screen], place, pending: pending[screen], at: home?.at, rows: home?.rows, button: home?.button, message: message || (home ? '' : 'Leggo da casa…'), tone, asking, notices: home?.checkSec === undefined ? undefined : noticesRun(), busy }
    // The new ones first: the page never gets shorter, and stays where it was scrolled.
    this.state.widgets = layout(size, view, measure).map((item) => draw(item, (pressed) => this.press(pressed)))
    widgets.forEach((w) => ui.deleteWidget(w))
  },

  /** A person is here. The alarm stays lit also with the wrist down, and is found again by who comes back soon. */
  touched() {
    const { screen, screens } = this.state
    this.state.touchedAt = Date.now()
    if (screen === ALARM) {
      setPageBrightTime({ brightTime: LIT_MS })
      pauseDropWristScreenOff({ duration: LIT_MS })
      stored.write('back', JSON.stringify({ screens, at: Date.now() }))
    } else if (stored.read('back')) {
      resetDropWristScreenOff()
      stored.write('back', '')
    }
  },

  press({ press, button }) {
    this.touched()
    if (this.state.sending) return
    if (press === 'command' && button.quick) this.quick(button)
    else if (press === 'confirm' || press === 'cancel') {
      if (!this.state.asking || Date.now() - this.state.askedAt < CONFIRM_AFTER_MS) return
      if (press === 'confirm') this.command(this.state.asking)
      else this.ask(null)
    } else if (this.state.reading[this.state.screen]) return
    else if (press === 'refresh') this.refresh()
    else if (press === 'notices') this.switchNotices()
    else if (press === 'command') button.confirm ? this.ask(button) : this.command(button)
  },

  /** To the next screen or the one before; from the first one, the watch's own way out. */
  swipe(gesture) {
    const { screens, screen, sending, asking } = this.state
    this.state.touchedAt = Date.now()
    if (gesture !== GESTURE_LEFT && gesture !== GESTURE_RIGHT) return false
    if (sending || asking) return true
    const at = screens.indexOf(screen) + (gesture === GESTURE_LEFT ? 1 : -1)
    if (at < 0) return false
    if (at < screens.length) {
      Object.assign(this.state, { screen: screens[at], message: '' })
      this.touched()
      this.lookAgain()
      scrollTo({ y: 0 })
      // What was read before stays in sight meanwhile.
      this.refresh()
    }
    return true
  },

  /** Opens the confirmation of a command, or goes back from it. */
  ask(button) {
    this.state.asking = button
    this.state.askedAt = Date.now()
    this.state.message = ''
    this.render()
    scrollTo({ y: 0 })
  },

  switchNotices() {
    if (noticesRun()) {
      wanted.write(false)
      stop({ file: NOTICES, complete_func: () => this.say('Notifiche spente', 'warn') })
    } else if (queryPermission({ permissions: PERMISSIONS }).every((code) => code === GRANTED)) this.startNotices()
    else {
      requestPermission({
        permissions: PERMISSIONS,
        callback: (codes) => (codes.every((code) => code === GRANTED) ? this.startNotices() : this.say('Senza i permessi niente notifiche', 'warn')),
      })
    }
  },

  startNotices() {
    start({
      file: NOTICES,
      complete_func: ({ result }) => {
        if (result) wanted.write(true)
        this.say(result ? 'Notifiche attive' : "L'orologio non avvia le notifiche", result ? 'on' : 'warn')
      },
    })
  },

  /** One line under the title. */
  say(message, tone) {
    // The page may be closed, or waiting for home: then the answer has its own words.
    if (this.state.gone || this.state.sending || this.state.reading[this.state.screen]) return
    Object.assign(this.state, { message, tone })
    this.render()
    scrollTo({ y: 0 })
  },

  async refresh() {
    const { screen, reading, pending } = this.state
    // A command on its way brings the screen after it: a reading now might tell the one before.
    if (reading[screen] || pending[screen]?.length > 0) return this.render()
    reading[screen] = true
    this.state.message = ''
    this.render()
    const turn = ++this.state.turn
    const answer = await this.askPhone(screen === HOME ? { method: 'home.read' } : { method: 'home.read', params: { screen } }, true)
    reading[screen] = false
    this.show(screen, turn, answer)
    // Turned on by the user, and stopped since: the watch was switched off, or another app took its place.
    if (!this.state.gone && !answer.error && wanted.read() && !noticesRun()) this.startNotices()
  },

  /** The next look of a screen that changes by itself, like the alarm. Only the latest answer decides it. */
  lookAgain(seconds) {
    const { state } = this
    if (state.again) clearTimeout(state.again)
    state.again = seconds ? setTimeout(() => this.look(), seconds * 1000) : null
  },

  /** Asks without touching the screen: it is painted again only if something changed, never under a finger. */
  async look() {
    const { state } = this
    const { screen } = state
    if (state.gone) return
    if (Date.now() - state.touchedAt > LOOKING_MS) return this.say('Non più in diretta: premi Aggiorna', 'warn')
    // A command brings the screen after it.
    if (state.sending || state.reading[screen] || state.pending[screen]?.length > 0) return this.lookAgain(1)
    const turn = ++state.turn
    const answer = await this.askPhone({ method: 'home.read', params: { screen, auto: true } }, true)
    if (state.gone || state.screen !== screen) return
    const same = !answer.error && JSON.stringify(answer) === JSON.stringify(state.homes[screen])
    if (same) this.lookAgain(answer.again)
    else this.show(screen, turn, answer)
  },

  /** Sent once: without an answer it is the user who looks and decides. */
  async command(button) {
    const { screen } = this.state
    Object.assign(this.state, { asking: null, sending: button, message: '' })
    this.render()
    // The outcome comes at the top, and the button may have been further down.
    scrollTo({ y: 0 })
    const turn = ++this.state.turn
    const answer = await this.askPhone({ method: 'home.command', params: { command: button.command } }, false)
    this.state.sending = null
    this.show(screen, turn, answer)
  },

  /** The screen stays as it is, and the other buttons work: a shutter can be stopped while it closes. */
  async quick(button) {
    const { screen } = this.state
    const pending = (this.state.pending[screen] ??= [])
    if (pending.includes(button.command)) return
    pending.push(button.command)
    this.state.message = ''
    this.render()
    const arrived = () => {
      if (pending.includes(button.command)) pending.splice(pending.indexOf(button.command), 1)
    }
    // The gate's button stops it too: the second press must not wait for the answer to the first.
    if (button.holdMs) {
      setTimeout(() => {
        arrived()
        if (!this.state.gone) this.render()
      }, button.holdMs)
    }
    const turn = ++this.state.turn
    const answer = await this.askPhone({ method: 'home.command', params: { command: button.command } }, false)
    arrived()
    this.show(screen, turn, answer)
    // Only what went wrong has words, at the top.
    if (!this.state.gone && this.state.message) scrollTo({ y: 0 })
  },

  /** A reading may be asked twice; a command never, and the user is told whether it left. */
  async askPhone(message, reading) {
    try {
      return await request(message, reading)
    } catch (error) {
      console.log('no answer from the phone', error.sent)
      if (reading) return { error: error.sent ? 'Il telefono non manda la risposta: premi Aggiorna' : 'Il telefono non risponde: apri Zepp' }
      return { error: error.sent ? 'Nessuna conferma: premi Aggiorna' : 'Comando non partito: apri Zepp' }
    }
  },

  show(screen, turn, answer) {
    const { state } = this
    // The page may have been closed meanwhile.
    if (state.gone) return
    if (state.screen === screen && state.homes[screen]?.waiting && !answer.error && !answer.waiting) buzz()
    if (!answer.error && !(turn < state.shown[screen])) {
      // An answer that took longer than a later one is old news.
      state.shown[screen] = turn
      state.homes[screen] = answer
      if (answer.screens) state.screens = answer.screens
    }
    if (state.screen === screen) {
      const words = answer.error ?? answer.outcome?.message
      if (words) Object.assign(state, { message: words, tone: answer.outcome?.done ? 'on' : 'warn' })
      this.lookAgain(answer.again)
    }
    // A question stays as it was asked, with its buttons under the finger.
    if (!state.asking) this.render()
  },

  onDestroy() {
    this.state.gone = true
    this.lookAgain()
    hangUp()
    offGesture()
    resetPageBrightTime()
    resetDropWristScreenOff()
  },
})
