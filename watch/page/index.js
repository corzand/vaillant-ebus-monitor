import { BasePage } from '@zeppos/zml/base-page'
import { getDeviceInfo, SCREEN_SHAPE_ROUND } from '@zos/device'
import { resetPageBrightTime, setPageBrightTime } from '@zos/display'
import { scrollTo } from '@zos/page'
import * as ui from '@zos/ui'
import { COLORS, layout } from '../shared/layout'

/** The phone asks the Pi through the tunnel: a few seconds, more the first time. */
const TIMEOUT_MS = 20000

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
        color: COLORS.strong,
        normal_color: item.color,
        press_color: item.pressed,
        click_func: () => onPress(item.press),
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
      Object.assign(this.state, { widgets: [], home: null, message: '', tone: 'warn', asking: false, sending: false, busy: false, gone: false })
    },

    build() {
      setPageBrightTime({ brightTime: 60000 })
      const { width, height, screenShape } = getDeviceInfo()
      this.state.screen = { width, height, round: screenShape === SCREEN_SHAPE_ROUND }
      this.refresh()
    },

    render() {
      const { home, message, tone, asking, sending, busy, screen } = this.state
      this.state.widgets.forEach((w) => ui.deleteWidget(w))
      // While a command is on its way only its message is shown: nothing to press by mistake.
      const view = sending
        ? { message: 'Accendo la pompa…', busy }
        : { at: home?.at, rows: home?.rows, action: home?.action, message: message || (home ? '' : 'Leggo da casa…'), tone, asking, busy }
      this.state.widgets = layout(screen, view, measure).map((item) => draw(item, (press) => this.press(press)))
    },

    press(what) {
      if (this.state.busy) return
      if (what === 'refresh') this.refresh()
      else if (what === 'confirm') this.hotWater()
      else this.ask(what === 'ask')
    },

    /** Opens the confirmation, or goes back from it. */
    ask(asking) {
      this.state.asking = asking
      this.state.message = ''
      this.render()
      scrollTo({ y: 0 })
    },

    refresh() {
      return this.send('home.read', 'Il telefono non risponde: apri Zepp')
    },

    /** The confirmed command, sent once: without an answer it is the user who looks and decides. */
    hotWater() {
      // Only from the confirmation.
      if (!this.state.asking) return
      this.state.asking = false
      this.state.sending = true
      return this.send('home.hotWater', 'Nessuna conferma: premi Aggiorna')
    },

    async send(method, silence) {
      if (this.state.busy) return
      this.state.busy = true
      this.state.message = ''
      this.render()
      let answer
      try {
        answer = await this.request({ method }, { timeout: TIMEOUT_MS })
      } catch (error) {
        this.error('no answer from the phone: %s', error?.message ?? String(error))
        answer = { error: silence }
      }
      // The page may have been closed meanwhile.
      if (this.state.gone) return
      this.state.busy = false
      this.state.sending = false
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
