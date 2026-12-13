import { BANDS, billSections, euro, monthName, type PeriodCost } from '../cost';
import type { Span } from '../period';
import { drawChart } from '../lib/charts';
import { $, api, card, clock, dateTime, el, fmt, nowSec, withUnit } from '../lib/dom';
import { shown } from '../lib/state';
import type { StoredEvent } from '../lib/types';

/**
 * Energia e spesa: the house and its parts, the photovoltaic system and the batteries, the cost, as
 * the server sums them (GET /api/energy).
 */


/** Energy (kWh) or cost (euro) of each part of the house (src/analytics/house.ts). */
interface Parts {
  heating: number;
  hotWater: number;
  cars: Record<string, number>;
  rest: number;
}

/** `GET /api/energy` (src/web/energy.ts): the house in bars and its totals, summed by the server. */
export interface EnergyAnswer {
  status: {
    authorized: boolean;
    lastUpdate: number | null;
    lastError: string | null;
    callsThisMonth: number;
    monthlyCalls: number;
    /** The grid meter's correction (SOLAREDGE_GRID_*): import and export are already corrected. */
    gridCorrection: { scale: number; offsetWh: number; until?: number } | null;
  };
  /** Cars whose charging is recognised, in their order (EV_CARS); empty = none. */
  cars: string[];
  bucket: 'quarter' | 'hour' | 'day' | 'month';
  /** The water heater's plug is read. */
  waterHeater: boolean;
  bars: {
    ts: number;
    quarters: number;
    pvQuarters: number;
    houseKwh: number;
    pvKwh: number;
    soe: number | null;
    kwh: Parts;
  }[];
  totals: {
    complete: number;
    houseKwh: number;
    pvKwh: number;
    importKwh: number;
    exportKwh: number;
    chargeKwh: number;
    dischargeKwh: number;
    heatPump: { kwh: number; houseKwh: number } | null;
    waterHeater: { kwh: number; houseKwh: number; quarters: number } | null;
    cars: Record<string, { kwh: number; sessions: number; uncertainKwh: number }>;
    lastSoe: number | null;
    eur: Parts | null;
  };
  /** The period's electricity bill when the server has a tariff (TARIFF_*); null = none. */
  cost: PeriodCost | null;
}

const QUARTER = 900;

/** Colours of the cars' bars, in the order of EV_CARS. */
export const CAR_COLORS = ['--ev1', '--ev2', '--ev3'];

/** Containers of the charts of the section, to remove them when it leaves the screen. */
export const ENERGY_CHARTS = ['chart-solar', 'chart-battery'];

const BUCKET_NAMES: Record<EnergyAnswer['bucket'], string> = { quarter: "per quarto d'ora", hour: 'oraria', day: 'giornaliera', month: 'mensile' };

/** null when the server does not read a photovoltaic system (404): the section stays hidden. */
async function loadEnergyAnswer(span: Span): Promise<EnergyAnswer | null> {
  const response = await fetch(`/api/energy?from=${span.from}&to=${span.to}`);
  if (response.status === 404) return null;
  const body = (await response.json()) as EnergyAnswer & { error?: string };
  if (!response.ok) throw new Error(body.error ?? response.statusText);
  return body;
}

export function renderSolar(solar: EnergyAnswer | null, changes: StoredEvent[], span: Span): void {
  const section = $('solar-section');
  section.hidden = solar === null;
  $('cost-section').hidden = !solar?.cost;
  if (solar === null) return;

  const waterHeater = solar.waterHeater;
  const cars = solar.cars;
  if (solar.cost) renderCost(solar.cost, solar.totals.eur, waterHeater, cars, span);
  // Average power over each bar, from its energy and its quarters with a complete balance.
  const bars = solar.bars.filter((b) => b.quarters > 0);
  const kw = (kwh: number, quarters: number) => kwh / (quarters / 4);
  const stack = {
    ts: bars.map((b) => b.ts),
    heating: bars.map((b) => kw(b.kwh.heating, b.quarters)),
    hotWater: bars.map((b) => kw(b.kwh.hotWater, b.quarters)),
    cars: Object.fromEntries(cars.map((name) => [name, bars.map((b) => kw(b.kwh.cars[name] ?? 0, b.quarters))])),
    rest: bars.map((b) => kw(b.kwh.rest, b.quarters)),
    pv: bars.map((b) => (b.pvQuarters > 0 ? kw(b.pvKwh, b.pvQuarters) : null)),
  };
  // The house consumption as stacked bars: heating heat pump, hot-water heat pump, each car's
  // charging, rest of the house. Each bar is drawn from zero to its running total, the tallest
  // first, so each covers the one under it.
  const sum = (...parts: number[][]) => stack.ts.map((_, i) => parts.reduce((a, p) => a + p[i]!, 0));
  // Running totals from the bottom: heating, hot water, then the cars in their order.
  const below: number[][] = [stack.heating, stack.hotWater];
  const carTotals = cars.map((name) => {
    below.push(stack.cars[name]!);
    return sum(...below);
  });
  if (cars.length > 0) {
    $('solar-parts').textContent = `Ogni barra è il consumo di tutta la casa, diviso in riscaldamento (aroTHERM), acqua calda (aroSTOR), ricariche delle auto (${cars.join(', ')}) e resto (elettrodomestici, luci).`;
  }
  $('solar-chart-title').textContent = `Consumi e produzione, media ${BUCKET_NAMES[solar.bucket]} (kW)`;
  drawChart(
    'chart-solar',
    [
      { key: 'rest', name: 'Resto della casa', color: '--rest', bars: true, digits: 2, legend: stack.rest },
      ...cars
        .map((name, i) => ({ key: `car${i}`, name: `${name} (ricarica)`, color: CAR_COLORS[i % CAR_COLORS.length]!, bars: true, digits: 2, legend: stack.cars[name]! }))
        .reverse(),
      ...(waterHeater ? [{ key: 'hotWater', name: 'aroSTOR (acqua calda)', color: '--dhw', bars: true, digits: 2, legend: stack.hotWater }] : []),
      { key: 'heating', name: 'aroTHERM (riscaldamento)', color: '--hp', bars: true, digits: 2 },
      { key: 'pv', name: 'Produzione FV', color: '--pv', stepped: true, digits: 2 },
    ],
    {
      ts: stack.ts,
      values: {
        rest: sum(...below, stack.rest),
        ...Object.fromEntries(carTotals.map((total, i) => [`car${i}`, total])),
        hotWater: sum(stack.heating, stack.hotWater),
        heating: stack.heating,
        pv: stack.pv,
      },
      resolution: 'raw',
    },
    changes,
    span,
  );
  drawChart(
    'chart-battery',
    [{ key: 'soe', name: 'Batterie', color: '--battery', digits: 0 }],
    { ts: solar.bars.map((b) => b.ts), values: { soe: solar.bars.map((b) => (b.soe === null ? null : b.soe * 100)) }, resolution: 'raw' },
    changes,
    span,
    [0, 100],
  );

  const t = { ...solar.totals, loadKwh: solar.totals.houseKwh };
  const pct = (part: number, whole: number) => (whole > 0 ? `${fmt((part / whole) * 100, 0)}%` : '—');

  const cards: HTMLElement[] = [];
  if (t.complete > 0) {
    cards.push(
      card('Consumo casa', withUnit(t.loadKwh, 'kWh'), `media ${withUnit(t.loadKwh / (t.complete / 4), 'kW', 2)}`),
      card(
        'Pompa di calore',
        t.heatPump ? `≈ ${fmt(t.heatPump.kwh)} kWh` : '—',
        t.heatPump ? `${pct(t.heatPump.kwh, t.heatPump.houseKwh)} del consumo della casa · dalla potenza letta sul bus` : 'nessuna lettura nei quarti d\'ora del periodo',
      ),
      ...(waterHeater
        ? [
            card(
              'Acqua calda (aroSTOR)',
              t.waterHeater ? `≈ ${fmt(t.waterHeater.kwh)} kWh` : '—',
              t.waterHeater
                ? `${pct(t.waterHeater.kwh, t.waterHeater.houseKwh)} del consumo della casa${t.waterHeater.quarters < t.complete * 0.95 ? ` nelle ${fmt(t.waterHeater.quarters / 4, 0)} ore misurate` : ''} · dalla presa`
                : 'nessuna lettura nei quarti d\'ora del periodo',
            ),
          ]
        : []),
      ...cars.map((name) => {
        const c = t.cars[name];
        return card(
          `Ricariche ${name}`,
          c ? `≈ ${fmt(c.kwh)} kWh` : '0 kWh',
          c
            ? `${c.sessions === 1 ? '1 ricarica' : `${c.sessions} ricariche`} · ${pct(c.kwh, t.loadKwh)} del consumo della casa${c.uncertainKwh >= 0.5 ? ` · ${fmt(c.uncertainKwh)} kWh con auto incerta` : ''}`
            : 'nessuna ricarica riconosciuta nel periodo',
        );
      }),
      card('Produzione fotovoltaico', withUnit(t.pvKwh, 'kWh'), t.pvKwh > 0 ? `usata in casa ${pct(t.pvKwh - t.exportKwh, t.pvKwh)}` : undefined),
      card('Dalla rete', withUnit(t.importKwh, 'kWh'), `verso la rete ${withUnit(t.exportKwh, 'kWh')}`),
      card('Autosufficienza', pct(t.loadKwh - t.importKwh, t.loadKwh), 'consumo coperto da fotovoltaico e batterie'),
      card('Batterie', t.lastSoe === null ? '—' : `${fmt(t.lastSoe * 100, 0)}%`, `caricate ${fmt(t.chargeKwh)} · scaricate ${fmt(t.dischargeKwh)} kWh`),
    );
  }
  $('solar-totals').replaceChildren(...cards);

  const note = $('solar-note');
  const parts: (string | HTMLElement)[] = [];
  const st = solar.status;
  if (!st.authorized) {
    const link = el('a', 'autorizza l\'accesso a SolarEdge');
    link.href = '/solaredge/authorize';
    parts.push('Collegamento a SolarEdge non autorizzato: ', link, '. ');
  }
  const expected = Math.max(1, Math.floor((Math.min(span.to, nowSec()) - span.from) / QUARTER));
  if (t.complete < expected * 0.9) {
    parts.push(
      t.complete === 0
        ? 'Nessun dato del fotovoltaico nel periodo. '
        : `Bilancio completo per il ${fmt(Math.min(1, t.complete / expected) * 100, 0)}% del periodo: i totali sono parziali. `,
    );
  }
  if (st.gridCorrection) {
    const until = st.gridCorrection.until;
    parts.push(
      `Prelievo e immissione sono corretti: il contatore di rete di SolarEdge segna il ${fmt(st.gridCorrection.scale * 100, 0)}% dell'energia reale (verificato sul contatore del distributore)${until ? `, fino al ${dateTime.format(new Date(until * 1000))}` : ''}. `,
    );
  }
  if (cars.length > 0) {
    parts.push('Le ricariche sono riconosciute dal profilo dei consumi, tolte le pompe di calore misurate. L\'auto si deduce soprattutto dall\'energia della ricarica: una batteria più piccola si riempie più spesso; è incerta vicino al suo limite. ');
  }
  if (st.lastUpdate !== null) {
    parts.push(`I dati arrivano da SolarEdge ogni 2 ore circa (ultimo aggiornamento ${dateTime.format(new Date(st.lastUpdate * 1000))}).`);
  }
  if (st.lastError) parts.push(` Ultimo errore: ${st.lastError}.`);
  note.replaceChildren(...parts);
}


// --- electricity cost ----------------------------------------------------------------------

export const dateOnly = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * The period's electricity bill: the total, the energy taken from the grid and the fixed charges, the
 * energy's cost split among heating, hot water, each car and the rest, the export's value, the latest
 * quarter, and the bill's sections.
 */
export function renderCost(cost: PeriodCost, split: Parts | null, waterHeater: boolean, cars: string[], span: Span): void {
  const cards: HTMLElement[] = [];
  const note: string[] = [];
  const share = (part: number) => (cost.variableEur > 0 ? `${fmt((part / cost.variableEur) * 100, 0)}% della spesa per l'energia` : undefined);
  if (cost.last && cost.from !== null && cost.to !== null && cost.rates) {
    const days = (cost.to - cost.from) / 86_400;
    const net = cost.exportEur !== null && cost.exportEur >= 0.005 ? ` · al netto dell'immissione ${euro(cost.totalEur - cost.exportEur, 2)}` : '';
    cards.push(card('Spesa del periodo', euro(cost.totalEur, 2), `IVA inclusa · ${euro(cost.totalEur / Math.max(days, 1 / 96), 2)} al giorno${net}`));
    const bands = BANDS.filter((b) => cost.bands[b].kwh > 0)
      .map((b) => `${b} ${fmt((cost.bands[b].kwh / cost.importKwh) * 100, 0)}%`)
      .join(' · ');
    cards.push(
      card(
        'Energia dalla rete',
        euro(cost.variableEur, 2),
        `${fmt(cost.importKwh, cost.importKwh < 10 ? 2 : 0)} kWh${cost.importKwh > 0 ? ` a ${euro(cost.variableEur / cost.importKwh, 3)}/kWh tutto compreso` : ''}${bands ? ` · ${bands}` : ''}`,
      ),
    );
    cards.push(card('Quote fisse e potenza', euro(cost.fixedEur, 2), `${euro(cost.rates.fixedEurPerDay, 2)} al giorno, qualunque sia il consumo`));
    if (split) {
      cards.push(card('Riscaldamento (aroTHERM)', euro(split.heating, 2), share(split.heating)));
      if (waterHeater) cards.push(card('Acqua calda (aroSTOR)', euro(split.hotWater, 2), share(split.hotWater)));
      for (const name of cars) cards.push(card(`Ricariche ${name}`, euro(split.cars[name] ?? 0, 2), share(split.cars[name] ?? 0)));
      cards.push(card('Resto della casa', euro(split.rest, 2), share(split.rest)));
    }
    if (cost.exportEur !== null) {
      const rate = cost.rates.exportEurPerKwh;
      cards.push(
        card(
          'Valore dell\'immissione',
          euro(cost.exportEur, 2),
          `${fmt(cost.exportKwh, cost.exportKwh < 10 ? 2 : 0)} kWh immessi${rate ? ` a ${euro(rate.F1, 3)}/kWh` : ''} · non tolto dalla spesa`,
        ),
      );
    }
    const last = cost.last;
    cards.push(
      card(
        'Ultimo quarto d\'ora',
        euro(last.eur, 3),
        `${clock.format(new Date(last.ts * 1000))}–${clock.format(new Date((last.ts + QUARTER) * 1000))} · ${
          last.importKwh > 0 ? `${fmt(last.importKwh, 2)} kWh dalla rete in ${last.band} · al ritmo di ${euro(last.eur * 4, 2)}/h` : 'niente dalla rete: la casa va a fotovoltaico e batterie'
        }`,
      ),
    );

    const table = el('table');
    table.append(el('thead'), el('tbody'));
    const head = el('tr');
    head.append(el('th', 'Voce'), el('th', 'Euro'));
    table.tHead!.append(head);
    const body = table.tBodies[0]!;
    for (const s of [...billSections(cost.items), { label: 'Totale', eur: cost.totalEur }]) {
      const row = el('tr');
      row.append(el('td', s.label), el('td', euro(s.eur, 2)));
      body.append(row);
    }
    $('cost-bill').replaceChildren(table);

    const prices = BANDS.map((b) => cost.rates!.eurPerKwh[b]);
    const sameInBands = prices.every((p) => Math.abs(p - prices[0]!) < 1e-9);
    note.push(
      `Spesa dal ${dateTime.format(new Date(cost.from * 1000))} alle ${dateTime.format(new Date(cost.to * 1000))}, l'ultimo quarto d'ora arrivato da SolarEdge.`,
      `Prezzi in vigore: ${sameInBands ? `${euro(prices[0]!, 4)}/kWh` : BANDS.map((b, i) => `${b} ${euro(prices[i]!, 4)}/kWh`).join(', ')} tutto compreso (energia, dispacciamento, trasporto, oneri di sistema, accise e IVA) e ${euro(cost.rates.fixedEurPerDay, 2)} al giorno di quote fisse e potenza.`,
      'La spesa per l\'energia è divisa quarto d\'ora per quarto d\'ora in proporzione ai consumi, come il fotovoltaico e le batterie; le quote fisse non sono divise.',
    );
    if (cost.regulatedUntil) {
      note.push(`Dispacciamento, trasporto e oneri di sistema sono i valori pubblicati da ARERA ogni mese, fino a ${monthName(cost.regulatedUntil)}; per i mesi dopo vale l'ultimo.`);
    }
  } else {
    $('cost-bill').replaceChildren();
    note.push('Nessun quarto d\'ora con prelievo noto e tariffa configurata nel periodo.');
  }
  if (cost.tariffFrom !== null && span.from < cost.tariffFrom) {
    note.push(`La tariffa è configurata dal ${dateOnly.format(new Date(cost.tariffFrom * 1000))}: prima la spesa non è calcolata.`);
  }
  $('cost-cards').replaceChildren(...cards);
  $('cost-note').textContent = note.join(' ');
}


/** Everything of the section for a span. */
export async function loadEnergy(span: Span): Promise<void> {
  try {
    const [changes, solar] = await Promise.all([
      api<StoredEvent[]>(`/api/events?kinds=setting_change&from=${span.from}&to=${span.to}`),
      loadEnergyAnswer(span),
    ]);
    if (span !== shown) return;
    if (solar === null) $('solar-missing').hidden = false;
    renderSolar(solar, changes, span);
  } catch (err) {
    if (span !== shown) return;
    for (const id of ENERGY_CHARTS) $(id).replaceChildren(el('p', `Errore: ${(err as Error).message}`, 'empty'));
  }
}
