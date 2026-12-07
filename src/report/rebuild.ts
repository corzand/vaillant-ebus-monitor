/**
 * `npm run report:rebuild -- 2026-11-16 [2026-11-17 …]`: recomputes the stored daily reports of the
 * given dates from the database, in order, and prints the email text. Sends nothing.
 * Used after a change to the report format. The rebuilt reports have no forecast (no past forecast data).
 */
import { loadConfig } from '../config.ts';
import { openDb } from '../store/db.ts';
import { buildDailyReport } from './build.ts';
import { formatDailyReport } from './format.ts';

const dates = process.argv.slice(2);
if (dates.length === 0 || dates.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d))) {
  console.error('Uso: npm run report:rebuild -- AAAA-MM-GG [AAAA-MM-GG …]');
  process.exit(1);
}

const db = openDb(loadConfig().dbPath);
try {
  for (const date of [...dates].sort()) {
    const mail = formatDailyReport(buildDailyReport(db, date));
    console.log(`== ${mail.subject}\n${mail.text}\n`);
  }
} finally {
  db.close();
}
