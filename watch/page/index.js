import { BasePage } from '@zeppos/zml/base-page'
import { queryPermission, requestPermission } from '@zos/app'
import { getAllAppServices, start, stop } from '@zos/app-service'
import { getDeviceInfo, SCREEN_SHAPE_ROUND } from '@zos/device'
import { resetPageBrightTime, setPageBrightTime } from '@zos/display'
import { scrollTo } from '@zos/page'
import { localStorage } from '@zos/storage'
import * as ui from '@zos/ui'
import { COLORS, layout } from '../shared/layout'

/** The phone asks the Pi through the tunnel: a few seconds, more the first time. */
const TIMEOUT_MS = 20000
/** A confirmation takes no touch before this: the second of a double one would give the command. */
const CONFIRM_AFTER_MS = 700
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
      Object.assign(this.state, { widgets: [], home: null, message: '', tone: 'warn', asking: null, askedAt: 0, sending: null, busy: false, gone: false })
    },

    build() {
      setPageBrightTime({ brightTime: 60000 })
      const { width, height, screenShape } = getDeviceInfo()
      this.state.screen = { width, height, round: screenShape === SCREEN_SHAPE_ROUND }
      this.refresh()
      // Turned on by the user, and stopped since: the watch was switched off, or another app took its place.
      if (wanted.read() && !noticesRun()) this.startNotices()
    },

    render() {
      const { home, message, tone, asking, sending, busy, screen } = this.state
      this.state.widgets.forEach((w) => ui.deleteWidget(w))
      // While a command is on its way only its message is shown: nothing to press by mistake.
      const view = sending
        ? { message: sending.busy, busy }
        : { at: home?.at, rows: home?.rows, button: home?.button, message: message || (home ? '' : 'Leggo da casa…'), tone, asking, notices: home?.checkSec === undefined ? undefined : noticesRun(), busy }
      this.state.widgets = layout(screen, view, measure).map((item) => draw(item, (pressed) => this.press(pressed)))
    },

    press({ press, button }) {
      if (this.state.busy) return
      if (press === 'refresh') this.refresh()
      else if (press === 'notices') this.switchNotices()
      else if (press === 'command') button.confirm ? this.ask(button) : this.command(button)
      else if (!this.state.asking || Date.now() - this.state.askedAt < CONFIRM_AFTER_MS) return
      else if (press === 'confirm') this.command(this.state.asking)
      else if (press === 'cancel') this.ask(null)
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
      if (this.state.gone || this.state.busy) return
      Object.assign(this.state, { message, tone })
      this.render()
      scrollTo({ y: 0 })
    },

    refresh() {
      return this.send({ method: 'home.read' }, 'Il telefono non risponde: apri Zepp')
    },

    /** Sent once: without an answer it is the user who looks and decides. */
    command(button) {
      this.state.asking = null
      this.state.sending = button
      const sent = this.send({ method: 'home.command', params: { command: button.command } }, 'Nessuna conferma: premi Aggiorna')
      // The outcome comes at the top, and the button may have been further down.
      scrollTo({ y: 0 })
      return sent
    },

    async send(request, silence) {
      if (this.state.busy) return
      this.state.busy = true
      this.state.message = ''
      this.render()
      let answer
      try {
        answer = await this.request(request, { timeout: TIMEOUT_MS })
      } catch (error) {
        this.error('no answer from the phone: %s', error?.message ?? String(error))
        answer = { error: silence }
      }
      // The page may have been closed meanwhile.
      if (this.state.gone) return
      this.state.busy = false
      this.state.sending = null
      if (answer.error) this.state.message = answer.error
      else {
        this.state.home = answer
        this.state.message = answer.outcome?.message ?? ''
      }
      this.state.tone = answer.outcome?.done ? 'on' : 'warn'
      this.render()
    },

    onDestroy() {
      this.state.gone = true
      resetPageBrightTime()
    },
  }),
)
