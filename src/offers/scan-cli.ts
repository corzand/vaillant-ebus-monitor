/**
 * `npm run offers:scan`: runs the weekly scan of the Portale Offerte now and prints the mail;
 * `npm run offers:scan -- --send` also sends it. The result is kept for the dashboard either way. Needs OFFERS_ZONE, the tariff and SolarEdge data.
 */
import { loadConfig } from '../config.ts';
import { consoleLogger } from '../log.ts';
import { createNotifier } from '../notify/notifier.ts';
import { openDb } from '../store/db.ts';
import { formatOffersMail, scanOffers, storeScan } from './scan.ts';

const config = loadConfig();
if (!config.offers || !config.tariff) {
  console.error('The scan needs OFFERS_ZONE and the TARIFF_ settings');
  process.exit(1);
}
const db = openDb(config.dbPath);
try {
  const result = await scanOffers(
    { db, tariff: config.tariff, offers: config.offers, ...(config.solarEdge?.gridCorrection ? { gridCorrection: config.solarEdge.gridCorrection } : {}) },
    Math.floor(Date.now() / 1000),
  );
  storeScan(db, result, Math.floor(Date.now() / 1000));
  const mail = formatOffersMail(result);
  console.log(`${mail.subject}\n\n${mail.text}`);
  if (process.argv.includes('--send')) await createNotifier(config.mail, consoleLogger).send(mail.subject, mail.text);
} finally {
  db.close();
}
