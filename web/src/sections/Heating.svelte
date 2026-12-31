<script lang="ts">
  import EventList from '../components/EventList.svelte';
  import StackedBars from '../components/StackedBars.svelte';
  import TimeChart from '../components/TimeChart.svelte';
  import { barSpan, type Part } from '../energy-view';
  import { heatingDays, periodKwhPerDegreeDay, type DayReport, type HeatingDay } from '../heating-view';
  import { addDays, daysOf } from '../period';
  import type { Line } from '../lib/charts';
  import { api } from '../lib/dom';
  import { compareSpanStore, periodSpan, setPeriod } from '../lib/state';
  import { alignBars } from '../compare';
  import type { CyclesAnswer, EnergyAnswer, PeriodSummary, Series, StoredEvent } from '../lib/types';
  import Cycles from './heating/Cycles.svelte';
  import DaysTable from './heating/DaysTable.svelte';
  import Radiator from './heating/Radiator.svelte';
  import RadiatorRoutine from './heating/RadiatorRoutine.svelte';
  import Totals from './heating/Totals.svelte';

  /**
   * Riscaldamento (aroTHERM): the figures of the period, the days, the charts, the cycles, the
   * anomalies, the days table and the settings, and the electric radiator when there is one ("Adesso" is above the period bar, heating/Now.svelte). Each part loads on its own, so a slow one does not hold the others.
   */
  const TEMP: Line[] = [
    { key: 'flowTemp', color: '--flow' },
    { key: 'returnTemp', color: '--return' },
    { key: 'flowCorrected', color: '--corrected', dashed: true },
    { key: 'flowSetpoint', color: '--setpoint', dashed: true },
    { key: 'outdoorTemp', color: '--outdoor' },
  ];
  const POWER: Line[] = [
    { key: 'electricPower', color: '--electric' },
    { key: 'thermalPower', color: '--thermal' },
  ];
  const MODULATION: Line[] = [{ key: 'compressorModulation', color: '--modulation' }];
  const COLS = [...TEMP, ...POWER, ...MODULATION].map((l) => l.key).join(',');
  const DAY_PARTS: Part[] = [{ id: 'kwh', label: 'kWh elettrici (contatore)', color: '--electric', href: null, value: () => 0 }];

  let summary = $state<PeriodSummary | null>(null);
  let days = $state<HeatingDay[] | null>(null);
  let cycles = $state<CyclesAnswer | null>(null);
  let events = $state<StoredEvent[]>([]);
  /** The readings with the span they were asked for: the charts redraw once, when both are new. */
  let charts = $state<{ series: Series; span: { from: number; to: number } } | null>(null);
  let cost = $state<{ eur: number; kwh: number | null; radiatorEur: number } | null | undefined>(undefined);
  /** The period compared with: its summary and days; null while there is no comparison or it loads. */
  let other = $state<{ summary: PeriodSummary; days: HeatingDay[]; from: number } | null>(null);
  let errors = $state<Record<string, string>>({});
  // The modulation chart is a technical detail: open on a large screen, closed on the phone.
  let technical = $state(window.matchMedia('(min-width: 641px)').matches);

  // The current parameters (#params) are drawn with "Adesso" (heating/Now.svelte, above the period bar).

  // The same APIs on the period compared with (the bus is read live: no cut needed).
  $effect(() => {
    const cmp = $compareSpanStore;
    let stale = false;
    other = null;
    if (!cmp) return;
    const { first, last } = daysOf(cmp);
    void Promise.all([
      api<PeriodSummary>(`/api/summary?from=${cmp.from}&to=${cmp.to}`),
      api<{ date: string; data: DayReport }[]>(`/api/daily?from=${first}&to=${addDays(last, 1)}`),
    ]).then(
      ([summary, reports]) => !stale && (other = { summary, days: heatingDays(reports, first, last), from: cmp.from }),
      () => {},
    );
    return () => {
      stale = true;
    };
  });

  $effect(() => {
    const span = $periodSpan;
    let stale = false;
    errors = {};
    cost = undefined;
    const load = <T,>(key: string, path: string, set: (v: T) => void) =>
      api<T>(path).then(
        (v) => !stale && set(v),
        (err: Error) => !stale && (errors = { ...errors, [key]: err.message }),
      );
    const q = `from=${span.from}&to=${span.to}`;
    const { first, last } = daysOf(span);
    void load<PeriodSummary>('summary', `/api/summary?${q}`, (v) => (summary = v));
    void load<{ date: string; data: DayReport }[]>('days', `/api/daily?from=${first}&to=${addDays(last, 1)}`, (v) => (days = heatingDays(v, first, last)));
    void load<CyclesAnswer>('cycles', `/api/cycles?${q}`, (v) => (cycles = v));
    void load<StoredEvent[]>('events', `/api/events?kinds=setting_change,anomaly&${q}`, (v) => (events = v));
    void load<Series>('series', `/api/series?cols=${COLS}&${q}`, (v) => (charts = { series: v, span }));
    // The share of the bill: only with SolarEdge and a tariff (404 or no cost otherwise).
    fetch(`/api/energy?${q}&bucket=day`)
      .then(async (r) => (r.ok ? ((await r.json()) as EnergyAnswer) : null))
      .then(
        (e) => !stale && (cost = e?.totals.eur ? { eur: e.totals.eur.heating, kwh: e.totals.heatPump?.kwh ?? null, radiatorEur: e.totals.eur.radiator } : null),
        () => !stale && (cost = null),
      );
    return () => {
      stale = true;
    };
  });

  const changes = $derived(events.filter((e) => e.kind === 'setting_change'));
  const anomalies = $derived(events.filter((e) => e.kind === 'anomaly'));
  const perDegreeDay = $derived(days ? periodKwhPerDegreeDay(days) : null);
  const dayTs = (date: string) => new Date(`${date}T00:00:00`).getTime() / 1000;
  const dayBars = $derived((days ?? []).map((d) => ({ ts: dayTs(d.date), values: [d.kwh ?? 0], line: d.degreeDays })));
  const otherDayBars = $derived(
    other
      ? alignBars(
          dayBars,
          $periodSpan.from,
          other.days.filter((d) => d.kwh !== null).map((d) => ({ ts: dayTs(d.date), value: d.kwh! })),
          other.from,
          'day',
        )
      : undefined,
  );
  const before = $derived($compareSpanStore ? (other ? { s: other.summary, perDegreeDay: periodKwhPerDegreeDay(other.days) } : undefined) : undefined);
</script>

<section aria-labelledby="totals-title">
  <h2 id="totals-title">Totali del periodo</h2>
  {#if errors['summary']}
    <p class="empty-note">Errore: {errors['summary']}</p>
  {:else if summary}
    <Totals s={summary} {perDegreeDay} {cost} {before} />
  {/if}
</section>

{#if dayBars.length >= 2}
  <section aria-labelledby="daybars-title">
    <h2 id="daybars-title">Per giorno</h2>
    <StackedBars
      bars={dayBars}
      parts={DAY_PARTS}
      bucket="day"
      unit="kWh"
      digits={0}
      lineLabel="Gradi-giorno"
      lineUnit="GG"
      lineColor="--outdoor"
      label="Energia elettrica della pompa di calore e gradi-giorno"
      axisLabel="kWh per giorno"
      compare={otherDayBars}
      onopen={(ts) => setPeriod(barSpan(ts, 'day'))}
    />
  </section>
{/if}

<section aria-labelledby="charts-title">
  <h2 id="charts-title">Grafici</h2>
  <p class="hint">
    Trascina su un grafico per ingrandire un intervallo: diventa il periodo di tutte le sezioni. Doppio clic per tornare al periodo precedente. Le linee
    tratteggiate verticali indicano i cambi di parametro.
  </p>
  {#if errors['series']}
    <p class="empty-note">Errore: {errors['series']}</p>
  {:else if charts}
    <h3>Temperature (°C)</h3>
    <TimeChart id="chart-temp" lines={TEMP} series={charts.series} span={charts.span} {changes} />
    <h3>Potenze (kW)</h3>
    <TimeChart id="chart-power" lines={POWER} series={charts.series} span={charts.span} {changes} />
    <details bind:open={technical}>
      <summary>Dettagli tecnici: modulazione del compressore</summary>
      {#if technical}
        <h3>Modulazione compressore (%)</h3>
        <TimeChart id="chart-mod" lines={MODULATION} series={charts.series} span={charts.span} {changes} />
      {/if}
    </details>
  {/if}
</section>

<section aria-labelledby="cycles-title">
  <h2 id="cycles-title">Cicli</h2>
  {#if errors['cycles']}
    <p class="empty-note">Errore: {errors['cycles']}</p>
  {:else if cycles}
    <Cycles data={cycles} />
  {/if}
</section>

<section aria-labelledby="anomalies-title">
  <h2 id="anomalies-title">Anomalie del periodo</h2>
  {#if anomalies.length === 0}
    <p class="hint">Nessuna anomalia nel periodo.</p>
  {:else}
    <EventList events={anomalies} />
  {/if}
</section>

<section aria-labelledby="days-title">
  <h2 id="days-title">Giorni</h2>
  {#if errors['days']}
    <p class="empty-note">Errore: {errors['days']}</p>
  {:else if days}
    <DaysTable {days} />
  {/if}
</section>

<Radiator cost={cost ? cost.radiatorEur : cost} />
<RadiatorRoutine />

<section aria-labelledby="params-title">
  <h2 id="params-title">Impostazioni</h2>
  <h3>Attuali</h3>
  <dl id="params" class="params"></dl>
  <h3>Modifiche nel periodo</h3>
  {#if changes.length === 0}
    <p class="hint">Nessuna modifica nel periodo.</p>
  {:else}
    <EventList events={changes} />
  {/if}
</section>

<style>
  details {
    margin-top: 12px;
  }

  summary {
    cursor: pointer;
    color: var(--accent);
    font-weight: 600;
    font-size: 0.9rem;
  }
</style>
