import { getCatalog, paramDigits, paramValue, STATE_NAMES } from '../lib/catalog';
import { $, api, at, card, duration, el, fmt, withUnit } from '../lib/dom';
import type { Health, Now, Today } from '../lib/types';

/**
 * "Adesso" and "Oggi", and the status line under the title. `refreshNow` runs on every section (the
 * status is always on screen); the cards and the parameters are drawn where their elements are.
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

export function renderToday(t: Today): void {
  const m = t.model;
  let electric: HTMLElement;
  if (t.electricKwh !== null && m !== null) {
    const days = m.days === 1 ? 'dal contatore di ieri' : `dal contatore degli ultimi ${m.days} giorni`;
    const compressor = m.perCompressorKwh > 0 ? `${withUnit(t.compressorKwh, 'kWh')} × ${fmt(1 + m.perCompressorKwh, 2)}` : withUnit(t.compressorKwh, 'kWh');
    electric = card(
      'Energia elettrica (stima)',
      `≈ ${withUnit(t.electricKwh, 'kWh')}`,
      `compressore ${compressor} + consumi fissi ${fmt(m.fixedKw * 1000, 0)} W × ${fmt(t.hours)} h (${days})`,
    );
  } else {
    const why =
      t.compressorKwh !== null && t.coverage < 0.9
        ? `dati del ${fmt(t.coverage * 100, 0)}% del tempo: stima non calcolata`
        : 'stima del totale non ancora disponibile: serve almeno un giorno del contatore';
    electric = card('Energia elettrica, solo compressore', withUnit(t.compressorKwh, 'kWh'), why);
  }
  electric.classList.add('electric');

  const thermal = card('Resa termica', withUnit(t.yieldKwh, 'kWh'), t.yieldTs === null ? 'nessuna lettura dopo mezzanotte' : `come il display del modulo · ${at(t.yieldTs)}`);
  thermal.classList.add('thermal');

  const cards = [electric, thermal];
  if (t.forecastKwh !== null) cards.push(card('Previsione per la giornata', `≈ ${withUnit(t.forecastKwh, 'kWh')}`, 'elettrica, dal report delle 8'));
  $('today').replaceChildren(...cards);
  $('today-title').textContent = `Oggi, da mezzanotte alle ${at(t.now)}`;
  $('today-note').textContent =
    'Durante il giorno nessun contatore elettrico si aggiorna. La stima somma l’energia del compressore e i consumi che la potenza istantanea non mostra (standby, riscaldamento del compressore, pompe), ricavati dal contatore dei giorni scorsi: per questo cresce anche a compressore fermo. Il valore del contatore della centralina arriva dopo mezzanotte, nella tabella dei giorni.';
}

export async function refreshToday(): Promise<void> {
  try {
    renderToday(await api<Today>('/api/today'));
  } catch (err) {
    $('today').replaceChildren(el('p', `Errore: ${(err as Error).message}`, 'empty-note'));
  }
}

export async function refreshNow(): Promise<void> {
  try {
    renderNow(await api<Now>('/api/now'));
  } catch (err) {
    $('status').replaceChildren(el('span', `Impossibile leggere i dati: ${(err as Error).message}`, 'bad'));
  }
}
