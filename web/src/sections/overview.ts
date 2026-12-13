import { getCatalog, paramDigits, paramValue, STATE_NAMES } from '../lib/catalog';
import { $, api, card, duration, el, fmt, withUnit } from '../lib/dom';
import type { Health, Now } from '../lib/types';

/**
 * The heat pump's "Adesso" cards and current settings (Riscaldamento), and the status line under the
 * title. `refreshNow` runs on every section (the status is always on screen); the cards and the
 * parameters are drawn where their elements are.
 */

export function renderNow(now: Now): void {
  const v = now.process?.values ?? {};
  const n = (key: string) => v[key] ?? null;
  const running = (n('compressorModulation') ?? 0) > 0 || (n('electricPower') ?? 0) > 0.05;
  const electric = n('electricPower');
  const thermal = n('thermalPower');
  const copNow = electric !== null && electric > 0.05 && thermal !== null ? thermal / electric : null;
  const flow = n('flowTemp');
  const ret = n('returnTemp');

  $('now-cards').replaceChildren(
    card('Compressore', running ? 'In funzione' : 'Fermo', `modulazione ${withUnit(n('compressorModulation'), '%', 0)}`, running),
    card('Potenza elettrica', withUnit(electric, 'kW', 2)),
    card('Potenza termica', withUnit(thermal, 'kW', 2), copNow === null ? undefined : `COP istantaneo ${fmt(copNow)}`),
    card('Mandata / ritorno', `${fmt(flow)} / ${fmt(ret)} °C`, flow !== null && ret !== null ? `salto ${fmt(flow - ret)} °C` : undefined),
    card('Mandata nominale', withUnit(n('flowSetpoint'), '°C'), `obiettivo PDC ${withUnit(n('flowCorrected'), '°C')}`),
    card('Esterna', withUnit(n('outdoorTemp'), '°C'), `aria in ingresso ${withUnit(n('airInletTemp'), '°C')}`),
    card('Ambiente (VRC 700)', withUnit(n('roomTemp'), '°C'), `umidità ${withUnit(n('roomHumidity'), '%', 0)} · sensore vicino alla porta`),
  );

  const params = Object.entries(getCatalog()).filter(([, d]) => d.group === 'parameter');
  $('params').replaceChildren(
    ...params.map(([key, d]) => {
      const row = el('div');
      const value = now.parameters[key];
      row.append(el('dt', d.label), el('dd', STATE_NAMES[key] ? paramValue(key, value) : withUnit(value, d.unit, paramDigits(key)).trim()));
      return row;
    }),
  );

  renderStatus(now.health);
}

export function renderStatus(h: Health): void {
  const parts: HTMLElement[] = [];
  if (h.busDown) parts.push(el('span', 'Bus eBUS non raggiungibile', 'bad'));
  else if (!h.ok) parts.push(el('span', 'Dati non aggiornati', 'warn'));
  parts.push(el('span', h.lastSuccessAgeSec === null ? 'nessuna lettura riuscita finora' : `ultima lettura ${duration(h.lastSuccessAgeSec)} fa`));
  if (!h.clockSynced) parts.push(el('span', 'ora del sistema non sincronizzata', 'warn'));
  if (h.lastFlushError) parts.push(el('span', `errore di scrittura: ${h.lastFlushError}`, 'bad'));
  if (Object.values(getCatalog()).some((d) => !d.verified)) parts.push(el('span', 'catalogo provvisorio'));
  const status = $('status');
  status.replaceChildren();
  parts.forEach((p, i) => {
    if (i > 0) status.append(' · ');
    status.append(p);
  });
}

export async function refreshNow(): Promise<void> {
  try {
    renderNow(await api<Now>('/api/now'));
  } catch (err) {
    $('status').replaceChildren(el('span', `Impossibile leggere i dati: ${(err as Error).message}`, 'bad'));
  }
}
