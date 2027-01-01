import { BaseSideService } from '@zeppos/zml/base-side'
import { answerOf, parseLink, requestOf } from '../shared/link'

/** Runs in the Zepp app on the phone: the watch has no network of its own. */
async function askHome(service, command) {
  const link = parseLink(service.settings.getItem('link'))
  if (!link) return { error: "Inserisci il codice nell'app Zepp, impostazioni di Casa" }
  try {
    return answerOf(await service.fetch({ ...requestOf(link, command), timeout: 15000 }))
  } catch (error) {
    service.error('no answer from home: %s', error?.message ?? String(error))
    // A command may have arrived all the same: it is not sent again, the watch is told to look.
    return { error: command ? 'Nessuna conferma da casa: premi Aggiorna' : 'Il telefono non raggiunge casa' }
  }
}

AppSideService(
  BaseSideService({
    onRequest(req, reply) {
      // Only our method: the library's own requests are answered by the library.
      if (req.method === 'home.read') askHome(this).then((answer) => reply(null, answer))
      else if (req.method === 'home.command') askHome(this, String(req.params.command)).then((answer) => reply(null, answer))
    },
  }),
)
