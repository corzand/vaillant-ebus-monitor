import { HOME_TIME_ZONE } from '../analytics/time.ts';
import type { DailyReport } from './daily.ts';

const ANOMALY_LABELS: Record<string, string> = {
  short_cycle: 'cicli corti del compressore',
  high_delta_t: 'salto mandata/ritorno sopra 8 °C',
  flow_above_request: 'mandata del ciclo oltre 5 °C sopra la richiesta della centralina',
  // Rule replaced on 23 Nov 2026; the label stays for the events already stored.
  flow_above_corrected: "mandata sopra l'obiettivo della pompa di calore (vecchia regola)",
  running_above_shutdown: 'compressore attivo sopra la soglia di spegnimento',
  heater_on: 'resistenza elettrica accesa',
  controller_error: 'errori della centralina',
};

const number = (v: number | null, digits = 1) =>
  v === null ? 'n/d' : new Intl.NumberFormat('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);

export function duration(sec: number | null): string {
  if (sec === null) return 'n/d';
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
}

const when = new Intl.DateTimeFormat('it-IT', { timeZone: HOME_TIME_ZONE, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const dayName = new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: '2-digit' });

const change = (value: number, ref: number) => `${value <= ref ? '' : '+'}${number(((value - ref) / ref) * 100, 0)}%`;

/** Plain-text daily report in Italian, for the email. */
export function formatDailyReport(r: DailyReport): { subject: string; text: string } {
  const partial = r.partial ?? false;
  const anomalies = Object.entries(r.anomalies).filter(([, n]) => n > 0);
  const c = r.counterDay ?? null;
  const recent = r.counterRecent ?? null;
  const old = r.comparison.oldSetupKwhPerDegreeDay;

  const lines = [
    `Periodo: ${when.format(new Date(r.window.start * 1000))} → ${when.format(new Date(r.window.end * 1000))}`,
    '',
    ...counterLines(r),
    recent === null
      ? 'Confronto con il vecchio assetto: non disponibile'
      : `${recent.days === 1 ? 'Ultimo giorno' : `Ultimi ${recent.days} giorni`}: ${number(recent.kwh, 0)} kWh su ${number(recent.degreeDays)} gradi-giorno → ${number(recent.kwhPerDegreeDay, 2)} kWh/GG; vecchio assetto ${number(old, 2)} (${change(recent.kwhPerDegreeDay, old)}), stessa misura`,
    '',
    `Ultime 24 ore, dalla potenza istantanea della pompa di calore (solo compressore: non conta standby e consumi sotto 0,1 kW):`,
    `Energia elettrica del compressore: ${number(r.electricKwh)} kWh; termica ${number(r.thermalKwh)} kWh; rapporto ${number(r.cop)}`,
    `Temperatura esterna media: ${number(r.meanOutdoor)} °C (${r.meanOutdoorSource === 'weather' ? `Open-Meteo; sonda ${number(r.meanOutdoorSensor)} °C` : 'sonda'}), ${number(r.degreeDays)} gradi-giorno`,
    `Compressore: ${r.cycles.count} cicli, durata media ${duration(r.cycles.avgSec)}, il più corto ${duration(r.cycles.minSec)}; ${number(r.compressorHours, 0)} h e ${number(r.compressorStarts, 0)} avvii dai contatori`,
    `Mandata media con compressore in funzione: ${number(r.meanFlowRunning)} °C`,
    `Anomalie: ${anomalies.length === 0 ? 'nessuna' : anomalies.map(([k, n]) => `${ANOMALY_LABELS[k] ?? k} (${n})`).join(', ')}`,
    `Dati raccolti: ${number(r.coverage * 100, 0)}% del periodo${partial ? ' (giornata incompleta: i kWh del compressore sono solo quelli misurati)' : ''}`,
    '',
    forecastLine(r),
    ...(r.forecastCheck ? [forecastCheckLine(r.forecastCheck)] : []),
  ];
  const headline = c && c.kwh !== null ? `${dayName.format(new Date(`${c.date}T12:00:00Z`))} ${number(c.kwh, 0)} kWh${c.kwhPerDegreeDay === null ? '' : `, ${number(c.kwhPerDegreeDay, 2)} kWh/GG`}` : 'contatore n/d';
  return {
    subject: partial ? `Report del ${r.date} (incompleto, ${number(r.coverage * 100, 0)}% dei dati): ${headline}` : `Report del ${r.date}: ${headline}`,
    text: lines.join('\n'),
  };
}

/** The reference figure: the controller counter on the previous calendar day, with the compressor-only integral next to it. */
function counterLines(r: DailyReport): string[] {
  const c = r.counterDay ?? null;
  if (!c || c.kwh === null) return ['Consumo elettrico di ieri (contatore della centralina): non disponibile'];
  const day = dayName.format(new Date(`${c.date}T12:00:00Z`));
  const lines = [
    `Consumo elettrico di ${day} (contatore della centralina, come il display, ±1 kWh): ${number(c.kwh, 0)} kWh` +
      (c.powerCut
        ? ': la centralina è rimasta senza corrente, giorno escluso dai confronti'
        : c.kwhPerDegreeDay === null
          ? ''
          : ` con ${number(c.degreeDays)} gradi-giorno (${number(c.meanOutdoor)} °C) → ${number(c.kwhPerDegreeDay, 2)} kWh/GG`),
  ];
  if (c.compressorKwh !== null) {
    lines.push(
      `Stesso giorno, solo compressore: ${number(c.compressorKwh)} kWh` +
        (c.kwh > 0 ? ` (${number((c.compressorKwh / c.kwh) * 100, 0)}% del contatore)` : '') +
        (c.thermalKwh === null ? '' : `; resa termica ${number(c.thermalKwh)} kWh`),
    );
  }
  return lines;
}

function forecastLine(r: DailyReport): string {
  const f = r.forecast;
  if (!f) return 'Previsione per oggi: non disponibile (servono almeno 3 giorni del contatore e il meteo previsto)';
  return `Previsione per oggi (00–24, contatore): circa ${number(f.kwh)} kWh (media esterna prevista ${number(f.meanOutdoor)} °C, ${number(f.degreeDays)} gradi-giorno × ${number(f.coefficient, 2)} kWh/GG degli ultimi ${f.days} giorni)`;
}

function forecastCheckLine(c: { forecastKwh: number; actualKwh: number }): string {
  const diff = c.forecastKwh > 0 ? ((c.actualKwh - c.forecastKwh) / c.forecastKwh) * 100 : null;
  return `Previsione per ieri: ${number(c.forecastKwh)} kWh, contatore ${number(c.actualKwh, 0)} kWh${diff === null ? '' : ` (${diff > 0 ? '+' : ''}${number(diff, 0)}%)`}`;
}

export function anomalyLabel(kind: string): string {
  return ANOMALY_LABELS[kind] ?? kind;
}
