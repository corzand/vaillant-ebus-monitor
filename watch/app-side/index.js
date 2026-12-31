import { BaseSideService } from '@zeppos/zml/base-side'
import { answerOf, parseLink, requestOf } from '../shared/link'

/** Runs in the Zepp app on the phone: the watch has no network of its own. */
async function readHome(service) {
  const link = parseLink(service.settings.getItem('link'))
  if (!link) return { error: "Inserisci il codice nell'app Zepp, impostazioni di Casa" }
  try {
    return answerOf(await service.fetch({ ...requestOf(link), timeout: 15000 }))
  } catch (error) {
    service.error('home not read: %s', error?.message ?? String(error))
    return { error: 'Il telefono non raggiunge casa' }
  }
}

AppSideService(
  BaseSideService({
    onRequest(req, reply) {
      // Only our method: the library's own requests are answered by the library.
      if (req.method === 'home.read') readHome(this).then((answer) => reply(null, answer))
    },
  }),
)
