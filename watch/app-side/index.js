import { BaseSideService } from '@zeppos/zml/base-side'
import { answerOf, parseLink, requestOf } from '../shared/link'
import { pack } from '../shared/messages'

/** Runs in the Zepp app on the phone: the watch has no network of its own. */
async function askHome(service, command, screen, auto) {
  const link = parseLink(service.settings.getItem('link'))
  if (!link) return { error: "Inserisci il codice nell'app Zepp, impostazioni di Casa" }
  try {
    return answerOf(await service.fetch({ ...requestOf(link, command, screen, auto), timeout: 15000 }))
  } catch (error) {
    service.error('no answer from home: %s', error?.message ?? String(error))
    // A command may have arrived all the same: it is not sent again, the watch is told to look.
    return { error: command ? 'Nessuna conferma da casa: premi Aggiorna' : 'Il telefono non raggiunge casa' }
  }
}

/** How the last answer went: told at once, and again at the next look, in case nobody was listening. */
let said
const SAID_MS = 15 * 60000

/** To the service that shows the notifications (app-service/notices.js). Silence, when home says nothing. */
function tellNews(service, home) {
  if (said && Date.now() - Number(said.id) > SAID_MS) said = undefined
  const news = { ...(home.error ? {} : { ask: home.notice ?? null, checkSec: home.checkSec ?? 6 * 3600 }), ...(said ? { say: said } : {}) }
  if (Object.keys(news).length > 0) service.call({ method: 'notice.news', news: pack(news) })
}

AppSideService(
  BaseSideService({
    onRequest(req, reply) {
      // Only our method: the library's own requests are answered by the library.
      if (req.method === 'home.read') askHome(this, undefined, req.params?.screen, req.params?.auto).then((answer) => reply(null, answer))
      else if (req.method === 'home.command') askHome(this, String(req.params.command)).then((answer) => reply(null, answer))
    },

    /** From the services, which do not wait. */
    async onCall(call) {
      if (call.method === 'notice.look') tellNews(this, await askHome(this))
      else if (call.method === 'notice.answer') {
        const home = await askHome(this, String(call.command))
        const done = home.outcome?.done === true
        said = { id: String(Date.now()), title: done ? 'Fatto' : 'Risposta non confermata', text: done ? home.outcome.message : 'Apri «Casa» e controlla' }
        tellNews(this, home)
      }
    },
  }),
)
