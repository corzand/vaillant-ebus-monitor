import { withGaps, type DhwAnswer } from '../dhw';
import type { Span } from '../period';
import { bands, drawChart } from '../lib/charts';
import { $, api, at, card, css, duration, el, fmt, nowSec, withUnit } from '../lib/dom';
import { shown } from '../lib/state';
import type { StoredEvent } from '../lib/types';

/** Acqua calda (aroSTOR) and its recirculation pump, from their plugs. */

// --- water heater (aroSTOR) ----------------------------------------------------------------

/** null when the server does not read the water-heater plug (404): the section stays hidden. */
export async function loadDhw(span: Span): Promise<DhwAnswer | null> {
  const response = await fetch(`/api/dhw?from=${span.from}&to=${span.to}`);
  if (response.status === 404) return null;
  const body = (await response.json()) as DhwAnswer & { error?: string };
  if (!response.ok) throw new Error(body.error ?? response.statusText);
  return body;
}

export function renderDhw(dhw: DhwAnswer | null, changes: StoredEvent[], span: Span): void {
  $('dhw-section').hidden = dhw === null;
  if (dhw === null) return;
  const { summary: s, status, series } = dhw;
  const quarter = series.resolution === 'quarter';
  $('dhw-chart-title').textContent = quarter ? 'Potenza assorbita, media per quarto d\'ora (W)' : 'Potenza assorbita (W)';
  const gapped = withGaps(series.ts, series.powerW, quarter ? 1800 : 180);
  const runs = dhw.recirc?.summary.runs ?? [];
  drawChart(
    'chart-dhw',
    [{ key: 'power', name: 'aroSTOR', color: '--dhw', digits: 0, ...(quarter ? { stepped: true } : {}) }],
    { ts: gapped.ts, values: { power: gapped.values }, resolution: 'raw' },
    changes,
    span,
    undefined,
    runs.length > 0 ? [bands(runs, css('--recirc'))] : [],
  );
  $('dhw-chart-note').hidden = runs.length === 0;

  const days = (Math.min(span.to, nowSec()) - span.from) / 86_400;
  const cy = s.cycles;
  const cards = [
    card('Energia', withUnit(s.kwh, 'kWh', s.kwh < 10 ? 2 : 1), days >= 1.5 ? `${fmt(s.kwh / days, 2)} kWh al giorno` : undefined),
    card(
      'Cicli del compressore',
      String(cy.count),
      cy.avgSec === null ? undefined : `durata media ${duration(cy.avgSec)} · più lungo ${duration(cy.maxSec)}`,
    ),
    card(
      'Resistenza elettrica',
      s.heater.starts === 0 ? 'mai accesa' : `${s.heater.starts} ${s.heater.starts === 1 ? 'accensione' : 'accensioni'}`,
      s.heater.starts === 0 ? 'sopra 1,2 kW nel periodo' : `${duration(s.heater.sec)} · ≈ ${fmt(s.heater.kwh, 2)} kWh`,
    ),
    card('In attesa', withUnit(s.standbyW, 'W', 1), 'potenza a compressore fermo'),
  ];
  const recirc = dhw.recirc;
  if (recirc) {
    const r = recirc.summary;
    const longest = r.runs.reduce((max, run) => Math.max(max, run.end - run.start), 0);
    const energy = r.kwh < 0.1 ? `≈ ${fmt(r.kwh * 1000, 0)} Wh` : `≈ ${fmt(r.kwh, 2)} kWh`;
    const details = r.starts === 0 ? ['nessun avvio nel periodo'] : [`${duration(r.sec)} in tutto`, energy];
    // Past the 20-minute alert: warning colour plus a sign, never colour alone.
    if (longest > 20 * 60) details.push(`⚠ il più lungo ${duration(longest)}`);
    const recircCard = card('Ricircolo', `${r.starts} ${r.starts === 1 ? 'avvio' : 'avvii'}`, details.join(' · '));
    if (longest > 20 * 60) recircCard.classList.add('warn');
    cards.push(recircCard);
  }
  const last = status.lastReading;
  if (last && status.lastReadingTs !== null) {
    cards.push(card('Ultima lettura', withUnit(last.powerW, 'W', 0), `${at(status.lastReadingTs)} · ${fmt(last.voltageV, 1)} V`, last.powerW >= 150));
  }
  $('dhw-totals').replaceChildren(...cards);

  const notes: string[] = [];
  if (s.coverage < 0.9) notes.push(`Letture per il ${fmt(s.coverage * 100, 0)}% del periodo: i totali sono parziali.`);
  if (status.failuresInARow > 0) notes.push(`La presa dell'aroSTOR non risponde da ${status.failuresInARow} ${status.failuresInARow === 1 ? 'minuto' : 'minuti'}${status.lastError ? ` (${status.lastError})` : ''}.`);
  const rs = recirc?.status;
  if (rs && rs.failuresInARow > 0) notes.push(`La presa del ricircolo non risponde da ${rs.failuresInARow} ${rs.failuresInARow === 1 ? 'minuto' : 'minuti'}.`);
  $('dhw-note').textContent = notes.join(' ');
}


/** Containers of the charts of the section, to remove them when it leaves the screen. */
export const DHW_CHARTS = ['chart-dhw'];

/** Everything of the section for a span. */
export async function loadDhwView(span: Span): Promise<void> {
  try {
    const [dhw, changes] = await Promise.all([loadDhw(span), api<StoredEvent[]>(`/api/events?kinds=setting_change&from=${span.from}&to=${span.to}`)]);
    if (span !== shown) return;
    if (dhw === null) $('dhw-missing').hidden = false;
    renderDhw(dhw, changes, span);
  } catch (err) {
    if (span !== shown) return;
    $('chart-dhw').replaceChildren(el('p', `Errore: ${(err as Error).message}`, 'empty'));
  }
}
