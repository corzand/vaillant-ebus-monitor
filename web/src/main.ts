import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import './style.css';
import {
  addDays,
  daysOf,
  fromLocalInput,
  fromQuery,
  resolve,
  samePeriod,
  spanError,
  toLocalInput,
  toQuery,
  zoomSpan,
  type Period,
  type Preset,
  type Span,
} from './period';
import { bucketSeconds, heatPumpQuarters, houseStack, plugQuarters, QUARTER, quarterKw, solarTotals, type SolarRow } from './solar';
import { withGaps, type DhwAnswer } from './dhw';
import { BANDS, billSections, euro, monthName, splitCost, type PeriodCost } from './cost';

// --- API types (mirror of the server answers) ------------------------------------------------

type Catalog = Record<string, { group: string; label: string; unit: string; verified: boolean }>;

interface Health {
  ok: boolean;
  clockSynced: boolean;
  busDown: boolean;
  lastSuccessAgeSec: number | null;
  lastFlushError: string | null;
}

interface Now {
  health: Health;
  process: { ts: number | null; values: Record<string, number | null> } | null;
  parameters: Record<string, number>;
  counters: Record<string, number | null> | null;
}

/** `GET /api/today` (src/report/today.ts). */
interface Today {
  since: number;
  now: number;
  hours: number;
  coverage: number;
  compressorKwh: number | null;
  electricKwh: number | null;
  model: { fixedKw: number; perCompressorKwh: number; days: number; kind: 'fixed' | 'fitted' } | null;
  yieldKwh: number | null;
  yieldTs: number | null;
  forecastKwh: number | null;
}

/** `GET /api/summary` (src/report/period.ts). */
interface PeriodSummary {
  hours: number;
  coverage: number;
  counter: { kwh: number | null; days: number; withValue: number; powerCuts: number; first: string | null; last: string | null };
  yieldKwh: number | null;
  yieldSource: 'display' | 'power' | 'mixed' | null;
  compressorKwh: number | null;
  electricKwh: number | null;
  model: { fixedKw: number; perCompressorKwh: number; days: number } | null;
  cop: number | null;
  runningSec: number | null;
  runningShare: number | null;
  cycles: { count: number; completeCount: number; avgSec: number | null; minSec: number | null; short: number };
  meanFlowRunning: number | null;
  meanOutdoor: number | null;
  meanOutdoorSource: 'weather' | 'sensor' | null;
  degreeDays: number | null;
}

interface Series {
  ts: number[];
  values: Record<string, (number | null)[]>;
  resolution: 'raw' | 'hour';
}

interface StoredEvent {
  id: number;
  kind: string;
  ts: number;
  tsEnd: number | null;
  data: Record<string, unknown> | null;
}

interface DailyReport {
  meanOutdoor: number | null;
  degreeDays: number | null;
  electricKwh: number | null;
  thermalKwh: number | null;
  cop: number | null;
  kwhPerDegreeDay: number | null;
  /** Controller counter on the calendar day before the report date; missing before 17 Nov 2026. */
  counterDay?: { date: string; kwh: number | null; powerCut?: boolean; meanOutdoor: number | null; degreeDays: number | null; kwhPerDegreeDay: number | null; compressorKwh: number | null } | null;
  cycles: { count: number; avgSec: number | null; minSec: number | null };
}

// --- helpers -------------------------------------------------------------------------------

const $ = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el;
};

const formatters = new Map<number, Intl.NumberFormat>();
function fmt(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  let f = formatters.get(digits);
  if (!f) formatters.set(digits, (f = new Intl.NumberFormat('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits })));
  return f.format(value);
}

const withUnit = (value: number | null | undefined, unit: string, digits = 1) => (value === null || value === undefined ? '—' : `${fmt(value, digits)} ${unit}`);

const dateTime = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const dayName = new Intl.DateTimeFormat('it-IT', { weekday: 'short', day: '2-digit', month: '2-digit' });

function duration(sec: number | null): string {
  if (sec === null) return '—';
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const nowSec = () => Math.floor(Date.now() / 1000);

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? response.statusText);
  return body;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

let catalog: Catalog = {};
const label = (key: string) => catalog[key]?.label ?? key;

const SHORT_LABELS: Record<string, string> = {
  heatCurve: 'curva',
  zone1DayTemp: 'giorno',
  zone1NightTemp: 'notte',
  minFlowTemp: 'mand. min',
  maxFlowTemp: 'mand. max',
  outdoorShutdownTemp: 'AT',
  operatingMode: 'modo',
  autoOffMode: 'autospegn.',
  roomActivation: 'att. ambiente',
  curveAdaptation: 'adatt. curva',
};
const paramDigits = (key: string) => (key === 'heatCurve' ? 2 : key.endsWith('Mode') ? 0 : 1);
/** Names of the states of the parameters stored as numbers (catalog `states`), as the VRC 700 display shows them. */
const STATE_NAMES: Record<string, Record<number, string>> = {
  operatingMode: { 0: 'Spento', 1: 'Auto', 2: 'Giorno', 3: 'Notte' },
  autoOffMode: { 0: 'Eco', 1: 'Notte' },
  roomActivation: { 0: 'Nessuno', 1: 'Modulazione', 2: 'Termostato' },
  curveAdaptation: { 0: 'no', 1: 'sì' },
};
const paramValue = (key: string, value: number | null | undefined) =>
  value === null || value === undefined ? '—' : (STATE_NAMES[key]?.[value] ?? fmt(value, paramDigits(key)));

// --- "Adesso" ------------------------------------------------------------------------------

function card(title: string, value: string, sub?: string, on = false): HTMLElement {
  const c = el('div', undefined, on ? 'card on' : 'card');
  c.append(el('div', title, 'label'), el('div', value, 'value'));
  if (sub) c.append(el('div', sub, 'sub'));
  return c;
}

function renderNow(now: Now): void {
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

  const params = Object.entries(catalog).filter(([, d]) => d.group === 'parameter');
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

function renderStatus(h: Health): void {
  const parts: HTMLElement[] = [];
  if (h.busDown) parts.push(el('span', 'Bus eBUS non raggiungibile', 'bad'));
  else if (!h.ok) parts.push(el('span', 'Dati non aggiornati', 'warn'));
  parts.push(el('span', h.lastSuccessAgeSec === null ? 'nessuna lettura riuscita finora' : `ultima lettura ${duration(h.lastSuccessAgeSec)} fa`));
  if (!h.clockSynced) parts.push(el('span', 'ora del sistema non sincronizzata', 'warn'));
  if (h.lastFlushError) parts.push(el('span', `errore di scrittura: ${h.lastFlushError}`, 'bad'));
  if (Object.values(catalog).some((d) => !d.verified)) parts.push(el('span', 'catalogo provvisorio'));
  const status = $('status');
  status.replaceChildren();
  parts.forEach((p, i) => {
    if (i > 0) status.append(' · ');
    status.append(p);
  });
}

// --- "Oggi" -------------------------------------------------------------------------------

const clock = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
const at = (ts: number) => clock.format(new Date(ts * 1000));

function renderToday(t: Today): void {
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

async function refreshToday(): Promise<void> {
  try {
    renderToday(await api<Today>('/api/today'));
  } catch (err) {
    $('today').replaceChildren(el('p', `Errore: ${(err as Error).message}`, 'empty-note'));
  }
}

async function refreshNow(): Promise<void> {
  try {
    renderNow(await api<Now>('/api/now'));
  } catch (err) {
    $('status').replaceChildren(el('span', `Impossibile leggere i dati: ${(err as Error).message}`, 'bad'));
  }
}

// --- charts --------------------------------------------------------------------------------

interface Line {
  key: string;
  color: string;
  dashed?: boolean;
  /** Legend name; default: the catalog label of `key`. */
  name?: string;
  /** Decimals in the legend (default 1). */
  digits?: number;
  /** Steps instead of slopes: for averages over an interval that starts at the timestamp. */
  stepped?: boolean;
  /** Area under the line, down to zero. */
  fill?: boolean;
  /** Bars from zero, starting at each timestamp and as wide as the step between timestamps. */
  bars?: boolean;
  /** Values shown in the legend instead of the plotted ones (a stacked series shows its own share). */
  legend?: readonly (number | null)[];
}

/** A colour variable with transparency, for areas: the variables hold #rrggbb values. */
function withAlpha(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

const CHARTS: { id: string; lines: Line[] }[] = [
  {
    id: 'chart-temp',
    lines: [
      { key: 'flowTemp', color: '--flow' },
      { key: 'returnTemp', color: '--return' },
      { key: 'flowCorrected', color: '--corrected', dashed: true },
      { key: 'flowSetpoint', color: '--setpoint', dashed: true },
      { key: 'outdoorTemp', color: '--outdoor' },
    ],
  },
  { id: 'chart-power', lines: [{ key: 'electricPower', color: '--electric' }, { key: 'thermalPower', color: '--thermal' }] },
  { id: 'chart-mod', lines: [{ key: 'compressorModulation', color: '--modulation' }] },
];

const plots = new Map<string, uPlot>();

/**
 * Label of changes drawn on one line: each parameter once, with its chain of values
 * (a value set and set back a minute later reads "giorno 17,5→18→17,5").
 */
function changeLabel(events: StoredEvent[]): string {
  const chains = new Map<string, number[]>();
  for (const e of events) {
    const key = String(e.data?.['key'] ?? '');
    const chain = chains.get(key);
    if (chain) chain.push(e.data?.['to'] as number);
    else chains.set(key, [e.data?.['from'] as number, e.data?.['to'] as number]);
  }
  return [...chains]
    .map(([key, values]) => `${SHORT_LABELS[key] ?? label(key)} ${values.map((v) => paramValue(key, v)).join('→')}`)
    .join(' · ');
}

/** Pixels below which two changes share one line and one label, instead of overlapping. */
const CHANGE_MERGE_PX = 48;

/** Dashed vertical line at each parameter change, labelled with what changed. */
function changeLines(changes: StoredEvent[]): uPlot.Plugin {
  const sorted = [...changes].sort((a, b) => a.ts - b.ts);
  return {
    hooks: {
      draw: [
        (u: uPlot) => {
          const ctx = u.ctx;
          const px = devicePixelRatio;
          const right = u.bbox.left + u.bbox.width;
          const groups: { x: number; events: StoredEvent[] }[] = [];
          for (const e of sorted) {
            const x = u.valToPos(e.ts, 'x', true);
            if (x < u.bbox.left || x > right) continue;
            const last = groups[groups.length - 1];
            if (last && x - last.x < CHANGE_MERGE_PX * px) last.events.push(e);
            else groups.push({ x, events: [e] });
          }
          ctx.save();
          ctx.strokeStyle = css('--change');
          ctx.fillStyle = css('--muted');
          ctx.setLineDash([4 * px, 4 * px]);
          ctx.lineWidth = px;
          ctx.font = `${11 * px}px system-ui, sans-serif`;
          ctx.textBaseline = 'top';
          for (const { x, events } of groups) {
            ctx.beginPath();
            ctx.moveTo(x, u.bbox.top);
            ctx.lineTo(x, u.bbox.top + u.bbox.height);
            ctx.stroke();
            // Label on the side with more room, shortened to fit.
            const onRight = right - x >= x - u.bbox.left;
            const room = (onRight ? right - x : x - u.bbox.left) - 8 * px;
            let text = changeLabel(events);
            while (text.length > 1 && ctx.measureText(text).width > room) text = `${text.slice(0, -2)}…`;
            ctx.textAlign = onRight ? 'left' : 'right';
            ctx.fillText(text, onRight ? x + 4 * px : x - 4 * px, u.bbox.top + 2 * px);
          }
          ctx.restore();
        },
      ],
    },
  };
}

const hourMinute = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
const dayMonth = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit' });

/** Italian tick labels: 24-hour times, `dd/mm` for whole days and at midnight. */
function timeTicks(_u: uPlot, splits: number[], _axis: number, _space: number, increment: number): string[] {
  return splits.map((ts) => {
    const d = new Date(ts * 1000);
    const midnight = d.getHours() === 0 && d.getMinutes() === 0;
    return increment >= 86_400 || midnight ? dayMonth.format(d) : hourMinute.format(d);
  });
}

function spanLength(sec: number): string {
  return sec >= 2 * 86_400 ? `${fmt(sec / 86_400)} g` : duration(sec);
}

/** While dragging, the span that will be shown, written on the highlighted band (on every chart: they are synced). */
function selectionLabel(): uPlot.Plugin {
  let text: HTMLElement | undefined;
  const update = (u: uPlot) => {
    if (!text) return;
    const { left, width } = u.select;
    if (width <= 0) {
      text.textContent = '';
      return;
    }
    const span = zoomSpan(u.posToVal(left, 'x'), u.posToVal(left + width, 'x'));
    text.textContent = `${dateTime.format(new Date(span.from * 1000))} → ${dateTime.format(new Date(span.to * 1000))} · ${spanLength(span.to - span.from)}`;
  };
  return {
    hooks: {
      ready: [
        (u: uPlot) => {
          text = el('span', undefined, 'select-label');
          u.root.querySelector('.u-select')?.append(text);
        },
      ],
      setCursor: [update],
      setSelect: [update],
    },
  };
}

/**
 * Zoom picked by a drag. uPlot passes the mouse-up to every synced chart and each reports the same
 * selection: the first one counts, and the period changes once uPlot is done with all of them.
 */
let pendingZoom: Span | null = null;

function onSelect(u: uPlot): void {
  if (u.select.width <= 0 || pendingZoom) return;
  pendingZoom = zoomSpan(u.posToVal(u.select.left, 'x'), u.posToVal(u.select.left + u.select.width, 'x'));
  setTimeout(() => {
    const span = pendingZoom!;
    pendingZoom = null;
    // Every chart zooms at once on the data it has; the finer data of the new period follows.
    for (const plot of plots.values()) {
      plot.setSelect({ left: 0, top: 0, width: 0, height: 0 });
      plot.setScale('x', { min: span.from, max: span.to });
    }
    setPeriod(span);
  });
}

/**
 * `yRange` fixes the vertical scale (a percentage reads 0–100); default: fitted to the data.
 * `extra` adds plugins, e.g. bands behind the lines.
 */
function drawChart(id: string, lines: Line[], series: Series, changes: StoredEvent[], span: Span, yRange?: [number, number], extra: uPlot.Plugin[] = []): void {
  const container = $(id);
  plots.get(id)?.destroy();
  plots.delete(id);
  container.replaceChildren();
  if (series.ts.length === 0) {
    container.append(el('p', 'Nessun dato nel periodo', 'empty'));
    return;
  }
  const axis = { stroke: css('--muted'), grid: { stroke: css('--border'), width: 1 }, ticks: { stroke: css('--border'), width: 1 } };
  const opts: uPlot.Options = {
    width: container.clientWidth,
    height: 220,
    scales: { x: { time: true, min: span.from, max: span.to }, ...(yRange ? { y: { range: yRange } } : {}) },
    cursor: {
      // Same crosshair and same drag band on all charts.
      sync: { key: 'period' },
      // The drag only selects: the period of the whole page changes (onSelect), not this chart's scale.
      drag: { x: true, y: false, setScale: false, dist: 5 },
      bind: {
        dblclick: () => (e: MouseEvent) => {
          if (e.button === 0) goBack();
          return null;
        },
      },
    },
    hooks: { setSelect: [onSelect] },
    series: [
      { label: 'Ora', value: (_u: uPlot, v: number | null) => (v === null ? '—' : dateTime.format(new Date(v * 1000))) },
      ...lines.map((l) => ({
        label: l.name ?? label(l.key),
        stroke: css(l.color),
        width: 1.5,
        ...(l.dashed ? { dash: [6, 4] } : {}),
        ...(l.stepped && uPlot.paths.stepped ? { paths: uPlot.paths.stepped({ align: 1 }) } : {}),
        ...(l.bars && uPlot.paths.bars ? { paths: uPlot.paths.bars({ align: 1, size: [1, Infinity], gap: 1 }), fill: withAlpha(css(l.color), 0.9), width: 0 } : {}),
        ...(l.fill ? { fill: withAlpha(css(l.color), 0.45) } : {}),
        spanGaps: false,
        points: { show: false },
        value: (_u: uPlot, v: number | null, _si: number, i: number | null) => fmt(l.legend && i !== null ? (l.legend[i] ?? null) : v, l.digits ?? 1),
      })),
    ],
    axes: [{ ...axis, values: timeTicks }, axis],
    plugins: [changeLines(changes), selectionLabel(), ...extra],
  };
  const data: uPlot.AlignedData = [series.ts, ...lines.map((l) => series.values[l.key] ?? [])];
  plots.set(id, new uPlot(opts, data, container));
}

async function loadCharts(span: Span): Promise<void> {
  const cols = CHARTS.flatMap((c) => c.lines.map((l) => l.key)).join(',');
  try {
    const [series, changes, solar, dhw] = await Promise.all([
      api<Series>(`/api/series?cols=${cols}&from=${span.from}&to=${span.to}`),
      api<StoredEvent[]>(`/api/events?kinds=setting_change&from=${span.from}&to=${span.to}`),
      loadSolar(span),
      loadDhw(span),
    ]);
    if (span !== shown) return;
    for (const c of CHARTS) drawChart(c.id, c.lines, series, changes, span);
    renderSolar(solar, series, changes, span, dhw);
    renderDhw(dhw, changes, span);
  } catch (err) {
    if (span !== shown) return;
    for (const id of [...CHARTS.map((c) => c.id), ...SOLAR_CHARTS]) $(id).replaceChildren(el('p', `Errore: ${(err as Error).message}`, 'empty'));
  }
}

// --- house and photovoltaic ----------------------------------------------------------------

/** `GET /api/solar` (src/solaredge/sync.ts): quarters in Wh, battery state 0–1. */
interface SolarAnswer {
  status: {
    authorized: boolean;
    lastUpdate: number | null;
    lastError: string | null;
    callsThisMonth: number;
    monthlyCalls: number;
    /** The grid meter's correction (SOLAREDGE_GRID_*): import and export in `rows` are already corrected. */
    gridCorrection: { scale: number; offsetWh: number; until?: number } | null;
  };
  /** Cars whose charging is recognised, in their order (EV_CARS); empty = none. */
  cars: string[];
  rows: SolarRow[];
  /** The period's electricity bill when the server has a tariff (TARIFF_*); null or missing = none. */
  cost?: PeriodCost | null;
}

/** Colours of the cars' bars, in the order of EV_CARS. */
const CAR_COLORS = ['--ev1', '--ev2', '--ev3'];

const SOLAR_CHARTS = ['chart-solar', 'chart-battery', 'chart-dhw'];

/** null when the server does not read a photovoltaic system (404): the section stays hidden. */
async function loadSolar(span: Span): Promise<SolarAnswer | null> {
  const response = await fetch(`/api/solar?from=${span.from}&to=${span.to}`);
  if (response.status === 404) return null;
  const body = (await response.json()) as SolarAnswer & { error?: string };
  if (!response.ok) throw new Error(body.error ?? response.statusText);
  return body;
}


function renderSolar(solar: SolarAnswer | null, series: Series, changes: StoredEvent[], span: Span, dhw: DhwAnswer | null): void {
  const section = $('solar-section');
  section.hidden = solar === null;
  $('cost-section').hidden = !solar?.cost;
  if (solar === null) return;

  const rows = solar.rows;
  const quarters = rows.map((r) => r.ts);
  const hp = heatPumpQuarters({ ts: series.ts, values: series.values['electricPower'] ?? [], resolution: series.resolution }, quarters);
  const waterHeater = dhw ? plugQuarters(dhw.series, quarters) : null;
  if (solar.cost) renderCost(solar.cost, rows, hp, waterHeater, solar.cars, span);
  const chartSeries = (values: Record<string, (number | null)[]>): Series => ({ ts: quarters, values, resolution: 'raw' });
  // The house consumption as stacked bars: heating heat pump, hot-water heat pump, each car's
  // charging, rest of the house. Each bar is drawn from zero to its running total, the tallest
  // first, so each covers the one under it.
  const bucket = bucketSeconds(Math.min(span.to, nowSec()) - span.from);
  const cars = solar.cars;
  const stack = houseStack(
    quarters,
    rows.map((r) => quarterKw(r.loadWh)),
    hp,
    waterHeater ?? [],
    rows.map((r) => quarterKw(r.pvWh)),
    bucket,
    rows.map((r) => (r.ev ? { car: r.ev.car, kw: quarterKw(r.ev.wh)! } : null)),
    cars,
  );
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
  $('solar-chart-title').textContent = `Consumi e produzione, media ${bucket === QUARTER ? 'per quarto d\'ora' : bucket === 3600 ? 'oraria' : 'giornaliera'} (kW)`;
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
    chartSeries({ soe: rows.map((r) => (r.batterySoe === null ? null : r.batterySoe * 100)) }),
    changes,
    span,
    [0, 100],
  );

  const t = solarTotals(rows, hp, waterHeater ?? []);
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

const dateOnly = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * The period's electricity bill: the total, the energy taken from the grid and the fixed charges, the
 * energy's cost split among heating, hot water, each car and the rest, the export's value, the latest
 * quarter, and the bill's sections.
 */
function renderCost(cost: PeriodCost, rows: SolarRow[], heatingKw: (number | null)[], hotWaterKw: (number | null)[] | null, cars: string[], span: Span): void {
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
    const split = splitCost(rows, heatingKw, hotWaterKw ?? [], cars);
    cards.push(card('Riscaldamento (aroTHERM)', euro(split.heating, 2), share(split.heating)));
    if (hotWaterKw) cards.push(card('Acqua calda (aroSTOR)', euro(split.hotWater, 2), share(split.hotWater)));
    for (const name of cars) cards.push(card(`Ricariche ${name}`, euro(split.cars[name] ?? 0, 2), share(split.cars[name] ?? 0)));
    cards.push(card('Resto della casa', euro(split.rest, 2), share(split.rest)));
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

// --- water heater (aroSTOR) ----------------------------------------------------------------

/** null when the server does not read the water-heater plug (404): the section stays hidden. */
async function loadDhw(span: Span): Promise<DhwAnswer | null> {
  const response = await fetch(`/api/dhw?from=${span.from}&to=${span.to}`);
  if (response.status === 404) return null;
  const body = (await response.json()) as DhwAnswer & { error?: string };
  if (!response.ok) throw new Error(body.error ?? response.statusText);
  return body;
}

function renderDhw(dhw: DhwAnswer | null, changes: StoredEvent[], span: Span): void {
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

/** Translucent bands behind the series, one per interval (recirculation-pump runs). */
function bands(intervals: readonly { start: number; end: number }[], fill: string): uPlot.Plugin {
  return {
    hooks: {
      drawClear: [
        (u: uPlot) => {
          const { ctx } = u;
          const { top, height } = u.bbox;
          ctx.save();
          ctx.fillStyle = fill;
          for (const r of intervals) {
            const x0 = Math.round(u.valToPos(r.start, 'x', true));
            const x1 = Math.round(u.valToPos(r.end, 'x', true));
            // At least 2 px, so that a 5-minute run stays visible over a whole week.
            ctx.fillRect(x0, top, Math.max(2 * devicePixelRatio, x1 - x0), height);
          }
          ctx.restore();
        },
      ],
    },
  };
}

// --- period --------------------------------------------------------------------------------

/** The one period of charts, days and events. From the address (`?range=7`, `?from=…&to=…`) at load. */
let period: Period = { preset: '1' };
/**
 * Span on screen. Loaders compare their own span with this one when the answer arrives: after a
 * newer change of period it is another object, and the stale answer is dropped.
 */
let shown: Span = resolve(period, nowSec());
/** Periods to go back to, most recent last (button "Indietro" and double click on a chart). */
const previous: Period[] = [];
const MAX_PREVIOUS = 30;

function setPeriod(next: Period, remember = true): void {
  if (remember && !samePeriod(next, period)) {
    previous.push(period);
    if (previous.length > MAX_PREVIOUS) previous.shift();
  }
  period = next;
  history.replaceState(null, '', `${location.pathname}?${toQuery(period)}`);
  void loadPeriod();
}

function goBack(): void {
  const before = previous.pop();
  if (before) setPeriod(before, false);
}

async function loadPeriod(): Promise<void> {
  const span = resolve(period, nowSec());
  shown = span;
  renderPeriodBar();
  await Promise.all([loadTotals(span), loadCharts(span), loadDays(span), loadEvents(span)]);
}

function renderPeriodBar(): void {
  document
    .querySelectorAll<HTMLButtonElement>('#period [data-preset]')
    .forEach((b) => b.setAttribute('aria-pressed', String('preset' in period && period.preset === b.dataset['preset'])));
  ($('period-from') as HTMLInputElement).value = toLocalInput(shown.from);
  ($('period-to') as HTMLInputElement).value = toLocalInput(shown.to);
  ($('period-back') as HTMLButtonElement).disabled = previous.length === 0;
  showPeriodError(null);
}

function showPeriodError(message: string | null): void {
  const error = $('period-error');
  error.textContent = message ?? '';
  error.hidden = message === null;
}

/** A mouse button is down: the periodic refresh waits, so that it does not redraw a chart under a drag. */
let pointerDown = false;

function setupPeriod(): void {
  const fromUrl = fromQuery(location.search);
  if (fromUrl) period = fromUrl;

  document
    .querySelectorAll<HTMLButtonElement>('#period [data-preset]')
    .forEach((b) => b.addEventListener('click', () => setPeriod({ preset: b.dataset['preset'] as Preset })));
  $('period').addEventListener('submit', (event) => {
    event.preventDefault();
    const from = fromLocalInput(($('period-from') as HTMLInputElement).value);
    const to = fromLocalInput(($('period-to') as HTMLInputElement).value);
    if (from === null || to === null) return showPeriodError('Data o ora non valida');
    const span = { from, to };
    const error = spanError(span);
    if (error) return showPeriodError(error);
    setPeriod(span);
  });
  $('period-back').addEventListener('click', goBack);

  window.addEventListener('mousedown', () => (pointerDown = true));
  window.addEventListener('mouseup', () => (pointerDown = false));
  let pending: number | undefined;
  window.addEventListener('resize', () => {
    clearTimeout(pending);
    pending = window.setTimeout(() => {
      for (const [id, plot] of plots) plot.setSize({ width: $(id).clientWidth, height: 220 });
    }, 150);
  });
}

// --- period totals -------------------------------------------------------------------------

const shortDay = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit' });
const dayLabel = (date: string) => shortDay.format(new Date(`${date}T12:00:00`));
const hoursText = (sec: number) => (sec >= 48 * 3600 ? `${fmt(sec / 3600, 0)} h` : duration(sec));

const YIELD_SOURCE: Record<string, string> = {
  display: 'come il display del modulo',
  power: 'dalla potenza termica',
  mixed: 'dal display del modulo e, dove manca, dalla potenza termica',
};

function renderTotals(s: PeriodSummary): void {
  const c = s.counter;
  const range = c.first && c.last ? (c.first === c.last ? dayLabel(c.first) : `${dayLabel(c.first)}–${dayLabel(c.last)}`) : '';
  const counterSub =
    c.days === 0
      ? 'nessun giorno intero nel periodo: il contatore della centralina conta a giorni'
      : `${c.days === 1 ? '1 giorno intero' : `${c.days} giorni interi`}, ${range}` +
        (c.withValue < c.days ? ` · ${c.withValue} con il dato` : '') +
        (c.powerCuts > 0 ? ' · con interruzioni di corrente' : '');
  const electric = card('Energia elettrica (contatore)', c.kwh === null ? '—' : `${fmt(c.kwh, 0)} kWh`, counterSub);
  electric.classList.add('electric');

  const thermal = card('Resa termica', withUnit(s.yieldKwh, 'kWh'), s.yieldSource === null ? 'nessun dato' : YIELD_SOURCE[s.yieldSource]);
  thermal.classList.add('thermal');

  let copSub: string;
  if (s.cop !== null && s.model !== null && s.electricKwh !== null) {
    const compressor = s.model.perCompressorKwh > 0 ? `${fmt(s.compressorKwh)} × ${fmt(1 + s.model.perCompressorKwh, 2)}` : fmt(s.compressorKwh);
    copSub = `su ≈ ${fmt(s.electricKwh)} kWh elettrici stimati: compressore ${compressor} + fissi ${fmt(s.model.fixedKw * 1000, 0)} W × ${fmt(s.hours, s.hours < 10 ? 1 : 0)} h`;
  } else if (s.compressorKwh !== null && s.coverage < 0.9) {
    copSub = `letture per il ${fmt(s.coverage * 100, 0)}% del periodo: stima non calcolata`;
  } else if (s.model === null) {
    copSub = 'serve almeno un giorno del contatore per stimare i consumi a fermo';
  } else {
    copSub = 'mancano i dati di potenza o di resa';
  }
  const copCard = card('COP stimato', s.cop === null ? '—' : `≈ ${fmt(s.cop)}`, copSub);

  const running = card('Compressore acceso', s.runningSec === null ? '—' : hoursText(s.runningSec), s.runningShare === null ? undefined : `${fmt(s.runningShare * 100, 0)}% del tempo`);

  const cy = s.cycles;
  const details: string[] = [];
  // A cycle with a gap in the readings has no trustworthy duration: say on how many the figures rest.
  if (cy.avgSec !== null) details.push(`durata media ${duration(cy.avgSec)}${cy.completeCount < cy.count ? ` (su ${cy.completeCount} completi)` : ''}`);
  if (cy.minSec !== null) details.push(`più corto ${duration(cy.minSec)}`);
  if (cy.completeCount > 0) details.push(cy.short === 0 ? 'nessuno sotto i 15 min' : `${cy.short} sotto i 15 min`);
  const cycles = card('Cicli', String(cy.count), details.length > 0 ? details.join(' · ') : undefined);

  const flow = card('Mandata media', withUnit(s.meanFlowRunning, '°C'), 'a compressore acceso');
  const outdoor = card(
    'Esterna media',
    withUnit(s.meanOutdoor, '°C'),
    s.degreeDays === null ? undefined : `${fmt(s.degreeDays)} gradi-giorno${s.meanOutdoorSource === 'sensor' ? ' · dalla sonda' : ''}`,
  );

  $('totals').replaceChildren(electric, thermal, copCard, running, cycles, flow, outdoor);
  $('totals-note').textContent =
    s.compressorKwh !== null && s.coverage < 0.9 ? `Letture per il ${fmt(s.coverage * 100, 0)}% del periodo: i totali sono parziali.` : '';
}

async function loadTotals(span: Span): Promise<void> {
  try {
    const summary = await api<PeriodSummary>(`/api/summary?from=${span.from}&to=${span.to}`);
    if (span === shown) renderTotals(summary);
  } catch (err) {
    if (span === shown) $('totals').replaceChildren(el('p', `Errore: ${(err as Error).message}`, 'empty-note'));
  }
}

// --- daily reports -------------------------------------------------------------------------

/** Old setup, 1–8 November 2026: ~33 kWh in 8 days (brief), mean 10.3 °C and 77.5 degree-days (Open-Meteo). */
const OLD_SETUP = { kwhPerDay: 33 / 8, meanOutdoor: 10.3, degreeDaysPerDay: 77.5 / 8, kwhPerDegreeDay: 33 / 77.5 };

async function loadDays(span: Span): Promise<void> {
  const container = $('days');
  // One row per calendar day: the controller counter steps after midnight, so the report of day D
  // holds day D−1. The days of the period are in the reports from its first day to the day after its last.
  const { first, last } = daysOf(span);
  let reports: { day: string; r: DailyReport }[];
  try {
    const all = await api<{ date: string; data: DailyReport }[]>(`/api/daily?from=${first}&to=${addDays(last, 1)}`);
    reports = all.map(({ date, data }) => ({ day: data.counterDay?.date ?? date, r: data })).filter(({ day }) => day >= first && day <= last);
  } catch (err) {
    if (span === shown) container.replaceChildren(el('p', `Errore: ${(err as Error).message}`, 'empty-note'));
    return;
  }
  if (span !== shown) return;
  const table = el('table');
  const head = el('tr');
  for (const h of ['Giorno', 'T est.', 'Gradi-giorno', 'kWh el. (contatore)', 'kWh el./GG', 'Solo compressore', 'Cicli', 'Durata media', 'Più corto']) head.append(el('th', h));
  table.append(el('thead'), el('tbody'));
  table.tHead!.append(head);
  const body = table.tBodies[0]!;
  for (const { day: date, r } of reports) {
    const c = r.counterDay ?? null;
    const row = el('tr');
    const day = dayName.format(new Date(`${date}T12:00:00`));
    const compressorShare = c && c.kwh && c.compressorKwh !== null ? ` (${fmt((c.compressorKwh / c.kwh) * 100, 0)}%)` : '';
    for (const cell of [
      day,
      withUnit(c?.meanOutdoor ?? null, '°C'),
      fmt(c?.degreeDays ?? null),
      c?.kwh === null || c?.kwh === undefined ? '—' : `${fmt(c.kwh, 0)} ±1${c.powerCut ? ' (impianto spento per una parte del giorno)' : ''}`,
      fmt(c?.kwhPerDegreeDay ?? null, 2),
      `${fmt(c?.compressorKwh ?? null)}${compressorShare}`,
      String(r.cycles.count),
      duration(r.cycles.avgSec),
      duration(r.cycles.minSec),
    ]) {
      row.append(el('td', cell));
    }
    body.append(row);
  }
  const reference = el('tr', undefined, 'reference');
  for (const cell of [
    'Vecchio assetto (1–8 nov, media)',
    withUnit(OLD_SETUP.meanOutdoor, '°C'),
    fmt(OLD_SETUP.degreeDaysPerDay),
    fmt(OLD_SETUP.kwhPerDay),
    fmt(OLD_SETUP.kwhPerDegreeDay, 2),
    '—',
    '—',
    '—',
    '—',
  ]) {
    reference.append(el('td', cell));
  }
  body.append(reference);
  container.replaceChildren(table);
  container.append(
    el(
      'p',
      'kWh elettrici dal contatore della centralina (lo stesso del display e del vecchio assetto), risoluzione 1 kWh. "Solo compressore" è la somma della potenza istantanea: non conta standby e consumi sotto 0,1 kW. Cicli: finestra 08–08 che termina il giorno dopo.',
      'empty-note',
    ),
  );
  if (reports.length === 0) container.prepend(el('p', 'Nessun giorno completo nel periodo: i dati di un giorno arrivano con il report delle 8:00 del giorno dopo.', 'empty-note'));
}

// --- events --------------------------------------------------------------------------------

const ANOMALY_LABELS: Record<string, string> = {
  short_cycle: 'ciclo corto del compressore',
  high_delta_t: 'salto mandata/ritorno sopra 8 °C',
  flow_above_request: 'mandata del ciclo oltre 5 °C sopra la richiesta della centralina',
  // Rule replaced on 23 Nov 2026; the label stays for the events already stored.
  flow_above_corrected: "mandata sopra l'obiettivo della pompa di calore (vecchia regola)",
  running_above_shutdown: 'compressore attivo sopra la soglia di spegnimento',
  heater_on: 'resistenza elettrica accesa',
  controller_error: 'errore della centralina',
};

function describe(e: StoredEvent): string {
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

async function loadEvents(span: Span): Promise<void> {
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

function setupNoteForm(): void {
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

// --- start ---------------------------------------------------------------------------------

async function start(): Promise<void> {
  try {
    catalog = await api<Catalog>('/api/catalog');
  } catch (err) {
    $('status').replaceChildren(el('span', `Impossibile contattare l'app: ${(err as Error).message}`, 'bad'));
    return;
  }
  setupPeriod();
  setupNoteForm();
  await Promise.all([refreshNow(), refreshToday(), loadPeriod()]);
  setInterval(() => void refreshNow(), 30_000);
  setInterval(() => void refreshToday(), 60_000);
  // A preset slides with the clock; a period typed in or dragged stays put. No refresh under a drag
  // or while the dates are being edited (it would overwrite them).
  setInterval(() => {
    if ('preset' in period && !pointerDown && !$('period').contains(document.activeElement)) void loadPeriod();
  }, 5 * 60_000);
}

void start();
