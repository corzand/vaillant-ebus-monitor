/**
 * `npm run recirc:simulate -- [days]`: what the recirculation logic (src/recirc/logic.ts) would have
 * done over the last days, against what the pump really did. Read only.
 *
 * Run it where the app runs: `docker exec pdc-monitor npm run recirc:simulate -- 2`.
 * Motion comes from the bathroom sensor; where none was stored (before it was read), the start of
 * each real run stands in for it, since the old routine started the pump on motion.
 */
import type { UnixSeconds } from '../analytics/types.ts';
import { openDb, type Db } from '../store/db.ts';
import { plugRows, RECIRC_DEVICE } from '../tuya/reader.ts';
import { RECIRC_ON_W, runsAbove } from '../tuya/summary.ts';
import { DEFAULT_RULES, RecircLogic, type Decision, type RecircRules } from './logic.ts';
import { motions, pipeTemps } from './store.ts';

const STEP_SEC = 5;

export interface SimulatedRun {
  start: UnixSeconds;
  stop: UnixSeconds;
  reason: string;
  tempStart: number | null;
}

export interface Simulation {
  from: UnixSeconds;
  to: UnixSeconds;
  real: { start: UnixSeconds; end: UnixSeconds }[];
  runs: SimulatedRun[];
  skipped: { ts: UnixSeconds; reason: string; temp: number | null }[];
  motionsUsed: 'sensor' | 'real runs';
}

export function simulate(db: Db, from: UnixSeconds, to: UnixSeconds, rules: RecircRules = DEFAULT_RULES): Simulation {
  const real = runsAbove(plugRows(db, RECIRC_DEVICE, from, to), RECIRC_ON_W, to);
  const sensor = motions(db, from, to);
  const triggers = sensor.length > 0 ? sensor : real.map((r) => r.start);
  const readings = pipeTemps(db, from - rules.probeStaleSec, to);
  type Ev = { ts: UnixSeconds; kind: 'reading'; temp: number } | { ts: UnixSeconds; kind: 'motion' };
  const events: Ev[] = [...readings.map((r) => ({ ts: r.ts, kind: 'reading' as const, temp: r.temp })), ...triggers.map((ts) => ({ ts, kind: 'motion' as const }))];
  events.sort((a, b) => a.ts - b.ts || (a.kind === 'reading' ? -1 : 1));

  const logic = new RecircLogic(rules);
  const runs: SimulatedRun[] = [];
  const skipped: Simulation['skipped'] = [];
  let open: { start: UnixSeconds; tempStart: number | null } | null = null;
  const apply = (ts: UnixSeconds, d: Decision | null) => {
    if (!d) return;
    if (d.action === 'start') open = { start: ts, tempStart: d.temp };
    else if (d.action === 'stop' && open) {
      runs.push({ ...open, stop: ts, reason: d.reason });
      open = null;
    } else if (d.action === 'skip' && ts >= from) skipped.push({ ts, reason: d.reason, temp: d.temp });
  };
  let clock = from;
  for (const ev of events) {
    // The clock runs between events, for the longest run.
    for (; logic.running() && clock + STEP_SEC < ev.ts; clock += STEP_SEC) apply(clock + STEP_SEC, logic.tick(clock + STEP_SEC));
    clock = ev.ts;
    if (ev.kind === 'reading') apply(ev.ts, logic.reading(ev.ts, ev.temp));
    else if (ev.ts >= from) apply(ev.ts, logic.motion(ev.ts));
  }
  for (; logic.running() && clock < to; clock += STEP_SEC) apply(clock + STEP_SEC, logic.tick(clock + STEP_SEC));
  return { from, to, real, runs, skipped, motionsUsed: sensor.length > 0 ? 'sensor' : 'real runs' };
}

function report(s: Simulation): string {
  const hm = (t: number) => new Date(t * 1000).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const ms = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
  const realMin = s.real.reduce((a, r) => a + r.end - r.start, 0) / 60;
  const simMin = s.runs.reduce((a, r) => a + r.stop - r.start, 0) / 60;
  const lines = [
    `Dal ${hm(s.from)} al ${hm(s.to)}; movimenti: ${s.motionsUsed === 'sensor' ? 'dal sensore' : 'le partenze vere della pompa'}`,
    `Pompa vera: ${s.real.length} accensioni, ${realMin.toFixed(0)} min. Con la logica: ${s.runs.length} accensioni, ${simMin.toFixed(0)} min (${realMin > 0 ? Math.round(100 * (1 - simMin / realMin)) : 0}% in meno).`,
    '',
    ...s.runs.map((r) => `accesa ${hm(r.start)}  tubo ${r.tempStart ?? '—'} °C  spenta dopo ${ms(r.stop - r.start)} (${r.reason === 'rising' ? 'il tubo sale' : 'tempo massimo'})`),
    '',
    ...Object.entries(
      s.skipped.reduce<Record<string, number>>((acc, k) => ((acc[k.reason] = (acc[k.reason] ?? 0) + 1), acc), {}),
    ).map(([reason, n]) => `movimenti senza accensione, ${reason === 'warm' ? 'tubo già caldo' : reason === 'pause' ? 'pausa dopo un\'accensione' : reason === 'hours' ? 'fuori orario' : 'pompa già accesa'}: ${n}`),
  ];
  return lines.join('\n');
}

if (import.meta.main) {
  const days = Number(process.argv[2] ?? 2);
  const db = openDb(process.env['DB_PATH'] ?? './data/pdc-monitor.db');
  const to = Math.floor(Date.now() / 1000);
  console.log(report(simulate(db, to - days * 86_400, to)));
  db.close();
}
