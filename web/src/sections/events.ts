import { label, paramValue } from '../lib/catalog';
import { duration, fmt } from '../lib/dom';
import type { StoredEvent } from '../lib/types';
import { ANOMALY_LABELS } from '../overview-view';
import { describeRadiatorSettings } from '../radiator-routine-view';
import { describeSettings, startLabel, stopLabel } from '../recirc-view';

/** One line for each kind of stored event (Eventi, Panoramica, Riscaldamento). */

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
    case 'dhw_outlet':
      return `Presa del bollitore trovata spenta e riaccesa dal Pi${length}`;
    case 'recirc_settings':
      return describeSettings(d);
    case 'recirc_auto':
      return `Ricircolo ${startLabel(String(d['start'] ?? ''))}${length}, spento perché ${stopLabel(String(d['stop'] ?? ''))}`;
    case 'radiator_settings':
      return describeRadiatorSettings(d);
    case 'recirc_skip':
      return `Ricircolo non acceso: tubo già a ${fmt(d['temp'] as number, 1)} °C`;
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
