import { BasePage } from '@zeppos/zml/base-page'
import { queryPermission, requestPermission } from '@zos/app'
import { getAllAppServices, start, stop } from '@zos/app-service'
import { getDeviceInfo, SCREEN_SHAPE_ROUND } from '@zos/device'
import { resetPageBrightTime, setPageBrightTime } from '@zos/display'
import { GESTURE_LEFT, GESTURE_RIGHT, offGesture, onGesture } from '@zos/interaction'
import { scrollTo } from '@zos/page'
import { localStorage } from '@zos/storage'
import * as ui from '@zos/ui'
import { COLORS, layout } from '../shared/layout'

/** The phone asks the Pi through the tunnel: a few seconds, more the first time. */
const TIMEOUT_MS = 20000
/** A confirmation takes no touch before this: the second of a double one would give the command. */
const CONFIRM_AFTER_MS = 700
const HOME = 'home'
/** Until the first answer of a screen brings its own. */
const TITLES = { lights: 'Luci', shutters: 'Persiane' }
/** The service that shows home's questions with the app closed, and what the watch asks the user for it. */
const NOTICES = 'app-service/notices'
const PERMISSIONS = ['device:os.bg_service', 'device:os.notification']
const GRANTED = 2

const noticesRun = () => getAllAppServices().some((file) => file.includes('notices'))
/** Whether the user wants them. Without the watch's storage the page works all the same. */
const wanted = {
  read() {
    try {
      return localStorage.getItem('notices') === 'on'
    } catch {
      return false
    }
  },
  write(on) {
    try {
      localStorage.setItem('notices', on ? 'on' : 'off')
    } catch {
      // Only the new start after the watch was switched off is lost.
    }
  },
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

Page(
  BasePage({
    state: {},

    onInit() {
      // `homes`: the last answer for each screen; `turn`: which request is the latest, and was for a
      // screen; `pending`: the quick commands on their way, by screen.
      Object.assign(this.state, { widgets: [], screen: HOME, screens: [HOME], homes: {}, turn: 0, shown: {}, pending: {}, message: '', tone: 'warn', asking: null, askedAt: 0, sending: null, reading: {}, gone: false })
    },

    build() {
      setPageBrightTime({ brightTime: 60000 })
      const { width, height, screenShape } = getDeviceInfo()
      this.state.size = { width, height, round: screenShape === SCREEN_SHAPE_ROUND }
      onGesture({ callback: (gesture) => this.swipe(gesture) })
      this.refresh()
      // Turned on by the user, and stopped since: the watch was switched off, or another app took its place.
      if (wanted.read() && !noticesRun()) this.startNotices()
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

    press({ press, button }) {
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
      if (gesture !== GESTURE_LEFT && gesture !== GESTURE_RIGHT) return false
      if (sending || asking) return true
      const at = screens.indexOf(screen) + (gesture === GESTURE_LEFT ? 1 : -1)
      if (at < 0) return false
      if (at < screens.length) {
        Object.assign(this.state, { screen: screens[at], message: '' })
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
      const answer = await this.askPhone(screen === HOME ? { method: 'home.read' } : { method: 'home.read', params: { screen } }, 'Il telefono non risponde: apri Zepp')
      reading[screen] = false
      this.show(screen, turn, answer)
    },

    /** Sent once: without an answer it is the user who looks and decides. */
    async command(button) {
      const { screen } = this.state
      Object.assign(this.state, { asking: null, sending: button, message: '' })
      this.render()
      // The outcome comes at the top, and the button may have been further down.
      scrollTo({ y: 0 })
      const turn = ++this.state.turn
      const answer = await this.askPhone({ method: 'home.command', params: { command: button.command } }, 'Nessuna conferma: premi Aggiorna')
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
      const turn = ++this.state.turn
      const answer = await this.askPhone({ method: 'home.command', params: { command: button.command } }, 'Nessuna conferma: premi Aggiorna')
      pending.splice(pending.indexOf(button.command), 1)
      this.show(screen, turn, answer)
      // Only what went wrong has words, at the top.
      if (!this.state.gone && this.state.message) scrollTo({ y: 0 })
    },

    async askPhone(request, silence) {
      try {
        return await this.request(request, { timeout: TIMEOUT_MS })
      } catch (error) {
        this.error('no answer from the phone: %s', error?.message ?? String(error))
        return { error: silence }
      }
    },

    show(screen, turn, answer) {
      const { state } = this
      // The page may have been closed meanwhile.
      if (state.gone) return
      if (!answer.error && !(turn < state.shown[screen])) {
        // An answer that took longer than a later one is old news.
        state.shown[screen] = turn
        state.homes[screen] = answer
        if (answer.screens) state.screens = answer.screens
      }
      if (state.screen === screen) {
        const words = answer.error ?? answer.outcome?.message
        if (words) Object.assign(state, { message: words, tone: answer.outcome?.done ? 'on' : 'warn' })
      }
      this.render()
    },

    onDestroy() {
      this.state.gone = true
      offGesture()
      resetPageBrightTime()
    },
  }),
)
