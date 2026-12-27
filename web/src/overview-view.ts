/**
 * Texts of the Panoramica, worked out from `/api/overview` (src/web/overview.ts). Pure, without
 * imports: the root tests load it directly.
 */

/** A problem as the server lists it (src/web/overview.ts). */
export type Problem =
  | { kind: 'bus_down'; lastSuccessAgeSec: number | null }
  | { kind: 'stale'; lastSuccessAgeSec: number | null }
  | { kind: 'clock' }
  | { kind: 'flush'; error: string }
  | { kind: 'anomaly'; anomaly: string; count: number; lastTs: number }
  | { kind: 'solar_unauthorized' }
  | { kind: 'solar_stale'; lastQuarterTs: number | null }
  | { kind: 'plug'; device: 'dhw' | 'recirc' | 'radiator'; lastReadingTs: number | null };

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

const PLUGS = {
  dhw: { name: "La presa dell'acqua calda", href: '#/acqua-calda' },
  recirc: { name: 'La presa del ricircolo', href: '#/acqua-calda' },
  radiator: { name: 'Lo Shelly del termosifone', href: '#/riscaldamento' },
} as const;

const number = (v: number, digits: number) => v.toLocaleString('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** How long ago, in words: "40 min", "3 h", "2 giorni". */
export function ago(sec: number): string {
  const min = Math.max(0, Math.round(sec / 60));
  if (min < 60) return `${min} min`;
  const hours = Math.round(min / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} giorni`;
}

export interface ProblemView {
  tone: 'bad' | 'warn';
  text: string;
  /** The section where it can be looked into. */
  href: string;
}

/** One line for each problem; `at` formats a time of day (the page's clock). */
export function problemView(p: Problem, now: number, at: (ts: number) => string): ProblemView {
  const lastReading = (age: number | null) => (age === null ? 'nessuna lettura riuscita finora' : `ultima lettura ${ago(age)} fa`);
  switch (p.kind) {
    case 'bus_down':
      return { tone: 'bad', text: `Bus eBUS non raggiungibile · ${lastReading(p.lastSuccessAgeSec)}`, href: '#/eventi' };
    case 'stale':
      return { tone: 'warn', text: `Dati della pompa di calore non aggiornati · ${lastReading(p.lastSuccessAgeSec)}`, href: '#/riscaldamento' };
    case 'clock':
      return { tone: 'warn', text: 'Ora del sistema non sincronizzata: le letture restano in attesa', href: '#/eventi' };
    case 'flush':
      return { tone: 'bad', text: `Errore di scrittura del database: ${p.error}`, href: '#/eventi' };
    case 'anomaly': {
      const what = ANOMALY_LABELS[p.anomaly] ?? p.anomaly;
      const when = p.count === 1 ? `alle ${at(p.lastTs)}` : `${p.count} volte nelle ultime 24 ore, l'ultima alle ${at(p.lastTs)}`;
      return { tone: 'warn', text: `Anomalia: ${what} · ${when}`, href: '#/eventi' };
    }
    case 'solar_unauthorized':
      return { tone: 'warn', text: 'SolarEdge non autorizzato: i dati della casa non arrivano', href: '#/energia' };
    case 'solar_stale':
      return {
        tone: 'warn',
        text: p.lastQuarterTs === null ? 'Nessun dato da SolarEdge' : `Dati SolarEdge fermi da ${ago(now - (p.lastQuarterTs + 900))}`,
        href: '#/energia',
      };
    case 'plug': {
      const { name, href } = PLUGS[p.device];
      const since = p.lastReadingTs === null ? 'non ha ancora risposto' : `non risponde da ${ago(now - p.lastReadingTs)}`;
      return { tone: 'warn', text: `${name} ${since}`, href };
    }
  }
}

/**
 * Yesterday at the same time against today: "ieri 5,4 kWh · +13%". The change shows only when
 * yesterday has enough to compare with; nothing without yesterday's figure.
 */
export function versus(today: number | null, yesterday: number | null, format: (v: number) => string, minBase = 0.1): string | undefined {
  if (yesterday === null) return undefined;
  const base = `ieri ${format(yesterday)}`;
  if (today === null || Math.abs(yesterday) < minBase) return base;
  const pct = Math.round(((today - yesterday) / Math.abs(yesterday)) * 100);
  return `${base} · ${pct > 0 ? '+' : pct < 0 ? '−' : '±'}${Math.abs(pct)}%`;
}

export const kwh = (v: number) => `${number(v, v >= 100 ? 0 : 1)} kWh`;
export const euroShort = (v: number) => `${number(v, 2)} €`;

/** The heat pump's figure for today: the estimate of its whole consumption, or the compressor alone. */
export function heatPumpToday(
  today: { electricKwh: number | null; compressorKwh: number | null },
  yesterday: { electricKwh: number | null; compressorKwh: number | null },
): { value: string; sub: string | undefined; estimate: boolean } {
  if (today.electricKwh !== null) {
    return { value: `≈ ${kwh(today.electricKwh)}`, sub: versus(today.electricKwh, yesterday.electricKwh, kwh), estimate: true };
  }
  const compressor = versus(today.compressorKwh, yesterday.compressorKwh, kwh);
  return {
    value: today.compressorKwh === null ? '—' : kwh(today.compressorKwh),
    sub: compressor ? `solo compressore · ${compressor}` : 'solo compressore',
    estimate: false,
  };
}
