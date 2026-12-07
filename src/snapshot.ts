/**
 * `npm run snapshot`: reads every catalog metric once, fresh from the bus (maxage=0), and prints
 * the values with the reading time. Used to validate the catalog against the displays (plan step B3).
 * Read-only: GET requests to ebusd, nothing written to the database.
 */
import { catalog } from '../catalog.ts';
import { mapValue } from './acquisition/mapping.ts';
import { validateCatalog, type MetricDef } from './catalog/types.ts';
import { loadConfig } from './config.ts';
import { EbusdClient, EbusdError } from './ebusd/client.ts';

const config = loadConfig();
validateCatalog(catalog);
const client = new EbusdClient(config.ebusdUrl, config.ebusdTimeoutMs);

const rows: string[][] = [['grandezza', 'valore', 'unità', 'grezzo', 'messaggio ebusd', 'verificato', 'problema']];
console.log(`Lettura del ${new Date().toLocaleString('it-IT', { timeZone: 'Europe/Rome' })} da ${config.ebusdUrl}\n`);

for (const [key, def] of Object.entries(catalog) as [string, MetricDef][]) {
  const source = `${def.source.circuit}/${def.source.message}${def.source.field ? `.${def.source.field}` : ''}`;
  try {
    // Passive messages (sent by a device on its own, e.g. hmu/SetMode) cannot be read fresh:
    // ebusd answers maxage=0 without fields, so fall back to the last value seen in 2 minutes.
    const reading = await client
      .read(def.source.circuit, def.source.message, 0)
      .catch((e: unknown) => (e instanceof EbusdError && e.kind === 'not_found' ? client.read(def.source.circuit, def.source.message, 120) : Promise.reject(e)));
    const mapped = mapValue(reading.fields, def);
    rows.push([key, mapped.value === null ? '—' : String(mapped.value), def.unit, JSON.stringify(mapped.raw) ?? '', source, def.verified ? 'sì' : 'no', mapped.problem ?? '']);
  } catch (err) {
    rows.push([key, '—', def.unit, '', source, def.verified ? 'sì' : 'no', err instanceof EbusdError ? err.kind : String(err)]);
  }
}

const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
for (const r of rows) console.log(r.map((cell, i) => cell.padEnd(widths[i]!)).join('  '));
