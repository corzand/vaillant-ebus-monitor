/**
 * `npm run inventory` (plan step B1, "Primo compito" of the brief): Markdown inventory of everything
 * ebusd knows, plus the check of the provisional catalog against it.
 *
 *   npm run inventory                  # only what ebusd already has (cached / seen passively): no bus traffic
 *   npm run inventory -- --read hmu    # also asks ebusd to read, one by one, the messages of a circuit
 *                                      # that have no value yet (GET with maxage, never writes)
 *
 * Output on stdout: redirect it to a file, e.g. `> docs/inventario-ebusd.md`.
 */
import { catalog } from '../catalog.ts';
import type { MetricDef } from './catalog/types.ts';
import { loadConfig } from './config.ts';

export interface InventoryField {
  name: string;
  value: unknown;
  unit?: string;
}

export interface InventoryMessage {
  circuit: string;
  name: string;
  passive: boolean;
  /** ebusd may write it (relevant for phase 4 only). */
  writable: boolean;
  lastup: number;
  fields: InventoryField[];
}

/** Flattens ebusd's `/data` answer (`{ circuit: { messages: { name: {...} } }, global: {...} }`). */
export function parseInventory(body: unknown): InventoryMessage[] {
  const result: InventoryMessage[] = [];
  if (typeof body !== 'object' || body === null) return result;
  for (const [circuit, content] of Object.entries(body as Record<string, unknown>)) {
    if (circuit === 'global') continue;
    const messages = (content as { messages?: Record<string, Record<string, unknown>> } | null)?.messages ?? {};
    for (const [key, m] of Object.entries(messages)) {
      const fields = Object.entries((m['fields'] as Record<string, { value?: unknown; unit?: string }> | undefined) ?? {}).map(([name, f]) => ({
        name,
        value: f?.value ?? null,
        ...(f?.unit ? { unit: f.unit } : {}),
      }));
      result.push({
        circuit,
        name: typeof m['name'] === 'string' ? m['name'] : key,
        passive: m['passive'] === true,
        writable: m['write'] === true,
        lastup: typeof m['lastup'] === 'number' ? m['lastup'] : 0,
        fields,
      });
    }
  }
  return result.sort((a, b) => a.circuit.localeCompare(b.circuit) || a.name.localeCompare(b.name));
}

const cell = (s: string) => s.replace(/\|/g, '\\|');
const fmtValue = (v: unknown) => (v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const fmtTime = (ts: number) => (ts > 0 ? new Date(ts * 1000).toLocaleString('it-IT', { timeZone: 'Europe/Rome' }) : 'mai');

export function renderInventory(messages: InventoryMessage[], defs: Readonly<Record<string, MetricDef>>, global: unknown, at: Date): string {
  const lines: string[] = [];
  lines.push(`# Inventario ebusd`, '', `Generato il ${at.toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}.`, '');
  lines.push('```json', JSON.stringify(global, null, 2), '```', '');

  lines.push('## Catalogo provvisorio a confronto', '');
  lines.push('| Grandezza | Messaggio nel catalogo | Trovato | Valore | Ultimo aggiornamento |', '|---|---|---|---|---|');
  for (const [key, def] of Object.entries(defs)) {
    const m = messages.find((x) => x.circuit === def.source.circuit && x.name === def.source.message);
    const field = m && (def.source.field ? m.fields.find((f) => f.name === def.source.field) : m.fields[0]);
    lines.push(
      `| ${key} (${cell(def.label)}) | ${def.source.circuit}/${def.source.message}${def.source.field ? `.${def.source.field}` : ''} | ${m ? 'sì' : '**no**'} | ${cell(fmtValue(field?.value))} ${field?.unit ?? ''} | ${m ? fmtTime(m.lastup) : ''} |`,
    );
  }

  const circuits = [...new Set(messages.map((m) => m.circuit))];
  lines.push('', `## Messaggi (${messages.length}) per circuito`, '');
  lines.push('"Spontaneo" = passivo: ebusd lo decodifica dal traffico tra centralina e pompa di calore, senza leggerlo. "Scrivibile" interessa solo la fase 4.', '');
  for (const circuit of circuits) {
    const list = messages.filter((m) => m.circuit === circuit);
    lines.push(`### ${circuit} (${list.length})`, '', '| Messaggio | Spontaneo | Scrivibile | Ultimo aggiornamento | Campi |', '|---|---|---|---|---|');
    for (const m of list) {
      const fields = m.fields.map((f) => `${f.name}=${fmtValue(f.value)}${f.unit ? ` ${f.unit}` : ''}`).join('; ') || '—';
      lines.push(`| ${cell(m.name)} | ${m.passive ? 'sì' : ''} | ${m.writable ? 'sì' : ''} | ${fmtTime(m.lastup)} | ${cell(fields)} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`ebusd HTTP ${response.status} on ${url}`);
  return response.json();
}

async function main(): Promise<void> {
  const config = loadConfig();
  const base = config.ebusdUrl.replace(/\/+$/, '');
  const readIndex = process.argv.indexOf('--read');
  const readCircuit = readIndex >= 0 ? process.argv[readIndex + 1] : undefined;

  if (readCircuit) {
    const before = parseInventory(await getJson(`${base}/data`)).filter((m) => m.circuit === readCircuit && m.lastup === 0 && !m.passive);
    console.error(`Lettura di ${before.length} messaggi di "${readCircuit}" senza valore (uno alla volta, solo GET)...`);
    for (const m of before) {
      await getJson(`${base}/data/${encodeURIComponent(m.circuit)}/${encodeURIComponent(m.name)}?maxage=86400&exact`).catch((err: Error) => console.error(`  ${m.name}: ${err.message}`));
      await new Promise((r) => setTimeout(r, 300)); // leave room on the bus for the controller
    }
  }
  const body = (await getJson(`${base}/data`)) as Record<string, unknown>;
  console.log(renderInventory(parseInventory(body), catalog, body['global'], new Date()));
}

if (import.meta.main) await main();
