/**
 * Report on the captures written by tools/rs485/capture.ps1.
 *
 *   npm run rs485:analyze -- <cartella o file .txt> [--gap 20] [--rows 300]
 *
 * For every capture (one per speed/parity): bytes, serial errors, Modbus frames found and the
 * share of bytes they cover. On the best one: who talks to whom, how often, and the table of
 * registers with their values. Without Modbus: the traffic split into bursts, for manual decoding.
 * Output in Italian: it is read by the user.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { type Analysis, type Capture, bursts, coverage, decode, int16, parseCapture, scanFrames } from './modbus.ts';

const MODBUS_COVERAGE = 0.5;

interface Scored {
  file: string;
  capture: Capture;
  frames: ReturnType<typeof scanFrames>;
  coverage: number;
}

function captureFiles(paths: string[]): string[] {
  return paths.flatMap((p) =>
    statSync(p).isDirectory()
      ? readdirSync(p)
          .filter((f) => f.endsWith('.txt'))
          .sort()
          .map((f) => join(p, f))
      : [p],
  );
}

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex').replace(/(..)/g, '$1 ').trim();
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const pad = (s: string | number, n: number): string => String(s).padStart(n);
const label = (c: Capture): string => `${c.meta['baud'] ?? '?'} ${(c.meta['parity'] ?? '?').slice(0, 1)}`;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : Number.NaN;
}

function summary(scored: Scored[]): void {
  console.log('## Catture\n');
  console.log('| file | velocità | byte | errori seriali | frame Modbus | copertura |');
  console.log('|---|---|---:|---:|---:|---:|');
  for (const s of scored) {
    const c = s.capture;
    console.log(`| ${basename(s.file)} | ${label(c)} | ${c.bytes.length} | ${c.errors.length} | ${s.frames.length} | ${pct(s.coverage)} |`);
  }
  console.log('');
}

function modbusReport(s: Scored, rows: number): void {
  const a: Analysis = decode(s.frames, s.capture.times);
  console.log(`## Modbus RTU trovato: ${label(s.capture)} (${basename(s.file)})\n`);

  const byAddr = new Map<number, { requests: number[]; responses: number; writes: number; exceptions: number; fcs: Set<number> }>();
  for (const f of a.frames) {
    const e = byAddr.get(f.addr) ?? { requests: [], responses: 0, writes: 0, exceptions: 0, fcs: new Set<number>() };
    byAddr.set(f.addr, e);
    e.fcs.add(f.fc);
    if (f.kind === 'read-request') e.requests.push(f.t);
    else if (f.kind === 'read-response') e.responses++;
    else if (f.kind === 'write') e.writes++;
    else if (f.kind === 'exception') e.exceptions++;
  }
  console.log('| indirizzo | funzioni | richieste | risposte | scritture | eccezioni | intervallo tipico tra richieste |');
  console.log('|---:|---|---:|---:|---:|---:|---:|');
  for (const [addr, e] of [...byAddr].sort((x, y) => x[0] - y[0])) {
    const gaps = e.requests.slice(1).map((t, k) => t - e.requests[k]!);
    const every = gaps.length ? `${(median(gaps) / 1000).toFixed(2)} s` : '—';
    console.log(`| ${addr} | ${[...e.fcs].sort((x, y) => x - y).join(', ')} | ${e.requests.length} | ${e.responses} | ${e.writes} | ${e.exceptions} | ${every} |`);
  }
  if (a.orphanResponses) console.log(`\nRisposte senza richiesta (registro iniziale sconosciuto): ${a.orphanResponses}`);

  console.log('\n## Registri\n');
  console.log('Valori grezzi a 16 bit. La colonna "÷10 (con segno)" aiuta a riconoscere temperature (205 = 20,5 °C) e umidità; confrontala con il pannello.\n');
  console.log('| ind. | tipo | registro | letture | scritture | primo | ultimo | min | max | cambi | ultimo ÷10 (con segno) |');
  console.log('|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of a.registers.slice(0, rows)) {
    const scaled = r.space === 'holding' || r.space === 'input' ? (int16(r.last) / 10).toFixed(1) : '';
    console.log(
      `| ${r.addr} | ${r.space} | ${r.reg} | ${r.reads} | ${r.writes} | ${r.first} | ${r.last} | ${r.min} | ${r.max} | ${r.changes} | ${scaled} |`,
    );
  }
  if (a.registers.length > rows) console.log(`\n… altri ${a.registers.length - rows} registri (aumenta --rows).`);

  const writes = a.frames.filter((f) => f.kind === 'write');
  if (writes.length) {
    console.log('\n## Scritture viste sul bus\n');
    for (const w of writes.slice(0, 50)) {
      if (w.kind === 'write') console.log(`- ${(w.t / 1000).toFixed(1)} s: indirizzo ${w.addr}, registro ${w.start}, valori ${w.values.join(' ')}`);
    }
  }
}

function burstReport(s: Scored, gapMs: number): void {
  const list = bursts(s.capture.chunks, gapMs);
  console.log(`## Nessun Modbus RTU riconosciuto. Traffico a pacchetti di ${label(s.capture)} (${basename(s.file)})\n`);
  console.log(`Pacchetti separati da più di ${gapMs} ms di silenzio: ${list.length}.\n`);
  const lengths = new Map<number, number>();
  for (const b of list) lengths.set(b.bytes.length, (lengths.get(b.bytes.length) ?? 0) + 1);
  console.log('Lunghezze più frequenti: ' + [...lengths].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([l, n]) => `${l} byte ×${n}`).join(', ') + '\n');
  console.log('```');
  for (const b of list.slice(0, 60)) {
    const gap = Number.isNaN(b.gap) ? '     ' : pad(Math.round(b.gap), 5);
    console.log(`${pad((b.t / 1000).toFixed(3), 8)} s  +${gap} ms  ${hex(b.bytes)}`);
  }
  console.log('```');
}

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { gap: { type: 'string', default: '20' }, rows: { type: 'string', default: '300' } },
  });
  if (positionals.length === 0) {
    console.error('Uso: npm run rs485:analyze -- <cartella o file .txt> [--gap 20] [--rows 300]');
    process.exit(2);
  }
  const scored: Scored[] = captureFiles(positionals).map((file) => {
    const capture = parseCapture(readFileSync(file, 'utf8'));
    const frames = scanFrames(capture.bytes);
    return { file, capture, frames, coverage: coverage(capture.bytes, frames) };
  });
  if (scored.length === 0) {
    console.error('Nessuna cattura .txt trovata.');
    process.exit(1);
  }
  summary(scored);

  const best = [...scored].sort((a, b) => b.coverage - a.coverage)[0]!;
  if (best.coverage >= MODBUS_COVERAGE && best.frames.length >= 10) {
    modbusReport(best, Number(values.rows));
    return;
  }
  // Not Modbus (or wrong speed everywhere): show the capture with traffic and the fewest serial
  // errors per byte, which is usually the right speed.
  const withData = scored.filter((s) => s.capture.bytes.length > 0);
  if (withData.length === 0) {
    console.log('Nessun byte ricevuto in nessuna cattura: controlla i collegamenti (A/B, GND) e che il pannello sia acceso.');
    return;
  }
  const cleanest = withData.sort((a, b) => a.capture.errors.length / a.capture.bytes.length - b.capture.errors.length / b.capture.bytes.length)[0]!;
  burstReport(cleanest, Number(values.gap));
}

main();
