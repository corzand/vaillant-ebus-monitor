/**
 * `npm run weather:backfill -- 2026-11-01 2026-11-12`: loads historical hourly temperatures from the
 * Open-Meteo archive into the database (e.g. for days before the app was running).
 */
import { loadConfig } from '../config.ts';
import { openDb } from '../store/db.ts';
import { fetchArchive, storeWeather } from './open-meteo.ts';

const [from, to] = process.argv.slice(2);
if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
  console.error('Usage: npm run weather:backfill -- YYYY-MM-DD YYYY-MM-DD');
  process.exit(1);
}
const config = loadConfig();
const db = openDb(config.dbPath);
const rows = await fetchArchive(config.weatherLocation, from, to);
console.log(`${storeWeather(db, rows)} hourly temperatures stored (${from} → ${to}) in ${config.dbPath}`);
db.close();
