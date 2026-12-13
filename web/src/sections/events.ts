import type { Span } from '../period';
import { label, paramValue } from '../lib/catalog';
import { $, api, dateTime, duration, el, fmt } from '../lib/dom';
import { shown } from '../lib/state';
import type { StoredEvent } from '../lib/types';

/** Eventi: notes, parameter changes, anomalies and the rest, in the period. */

// --- events --------------------------------------------------------------------------------

export const ANOMALY_LABELS: Record<string, string> = {
  short_cycle: 'ciclo corto del compressore',
  high_delta_t: 'salto mandata/ritorno sopra 8 °C',
  flow_above_request: 'mandata del ciclo oltre 5 °C sopra la richiesta della centralina',
  // Rule replaced on 23 Nov 2026; the label stays for the events already stored.
  flow_above_corrected: "mandata sopra l'obiettivo della pompa di calore (vecchia regola)",
  running_above_shutdown: 'compressore attivo sopra la soglia di spegnimento',
  heater_on: 'resistenza elettrica accesa',
  controller_error: 'errore della centralina',
};

export function describe(e: StoredEvent): string {
  const d = e.data ?? {};
  const key = String(d['key'] ?? '');
  const length = e.tsEnd === null ? '' : ` (${duration(e.tsEnd - e.ts)})`;
  switch (e.kind) {
    case 'setting_change':
      return `${label(key)}: ${paramValue(key, d['from'] as number)} → ${paramValue(key, d['to'] as number)}`;
    case 'setting_baseline':
      return `${label(key)}: valore iniziale ${paramValue(key, d['value'] as number)}`;
    case 'bus_down':
      return `Bus eBUS non raggiungibile${length}`;
    case 'note':
      return `Nota: ${String(d['text'] ?? '')}`;
    case 'anomaly':
      return `Anomalia: ${ANOMALY_LABELS[String(d['kind'])] ?? String(d['kind'])}${length}`;
    case 'samples_dropped':
      return `${String(d['count'])} letture perse (ora non sincronizzata)`;
    case 'deploy':
      // The short commit hash, as GitHub shows it: the full one (40 characters) widened the page on a phone.
      return `Aggiornamento dell'app ${String(d['version'] ?? '').slice(0, 7)}`;
    case 'clock_set':
      return `Orologio della VRC 700 ${d['ok'] ? 'corretto' : 'NON corretto'}: segnava ${String(d['before'])}, scritto ${String(d['written'])}`;
    case 'restart_test':
      if (d['failed'] !== undefined) return `Prova di ripartenza non partita: ${String(d['failed'])}`;
      return e.tsEnd === null
        ? 'Prova di ripartenza: ZONE 1 su Spento, in corso'
        : `Prova di ripartenza: ZONE 1 su Spento${length}${d['restore'] === 'found' ? ', poi cambiata dal display' : ', poi di nuovo su Giorno'}`;
    case 'recirc_long':
      return e.tsEnd === null ? 'Ricircolo acceso oltre i 20 minuti, ancora acceso' : `Ricircolo acceso a lungo${length}`;
    case 'low_regime':
      return `Regime basso${length}, ${fmt(d['steadyKw'] as number, 1)} kW${d['afterDefrost'] ? ', dopo uno sbrinamento' : ''}`;
    case 'restart_test_done':
      return `Prova di ripartenza conclusa: regime basso in ${String(d['low'])} ripartenze su ${String(d['restarts'])}`;
    case 'modulation_test': {
      const outcome = String(d['outcome'] ?? '');
      if (outcome === 'start_failed') return `Prova della modulazione ambiente non partita: ${String(d['reason'] ?? '')}`;
      if (e.tsEnd === null) return 'Prova della modulazione ambiente in corso (Modulazione, giorno 20,0 °C, curva 0,10)';
      const how = outcome === 'stopped' ? `, interrotta: ${String(d['reason'] ?? '')}` : outcome === 'display' ? ', fermata da modifiche al display' : ', conclusa';
      return `Prova della modulazione ambiente${length}${how}`;
    }
    default:
      return e.kind;
  }
}

export async function loadEvents(span: Span): Promise<void> {
  const list = $('events');
  try {
    const kinds = 'setting_change,setting_baseline,bus_down,note,anomaly,samples_dropped,deploy,clock_set,restart_test,restart_test_done,low_regime,modulation_test';
    const events = await api<StoredEvent[]>(`/api/events?from=${span.from}&to=${span.to}&kinds=${kinds}`);
    if (span !== shown) return;
    list.replaceChildren(
      ...events.map((e) => {
        const item = el('li', undefined, `kind-${e.kind}`);
        const time = el('time', dateTime.format(new Date(e.ts * 1000)));
        time.dateTime = new Date(e.ts * 1000).toISOString();
        item.append(time, el('span', describe(e)));
        return item;
      }),
    );
    if (events.length === 0) list.append(el('li', 'Nessun evento nel periodo', 'empty-note'));
  } catch (err) {
    if (span === shown) list.replaceChildren(el('li', `Errore: ${(err as Error).message}`, 'empty-note'));
  }
}

export function setupNoteForm(): void {
  const form = $('note-form') as HTMLFormElement;
  const input = $('note-text') as HTMLInputElement;
  const placeholder = input.placeholder;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    try {
      const saved = await api<{ id: number; ts: number }>('/api/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
      input.value = '';
      // A note is written now: with a period in the past it is saved but not in the list.
      const outside = saved.ts < shown.from || saved.ts >= shown.to;
      input.placeholder = outside ? 'Nota salvata: è fuori dal periodo mostrato' : placeholder;
      await loadEvents(shown);
    } catch (err) {
      alert(`Nota non salvata: ${(err as Error).message}`);
    }
  });
}
