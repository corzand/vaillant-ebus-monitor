<script lang="ts">
  import Card from '../components/Card.svelte';
  import StackedBars from '../components/StackedBars.svelte';
  import TimeChart from '../components/TimeChart.svelte';
  import { euro } from '../cost';
  import { longestRun, RECIRC_LONG_SEC, withGaps, type DhwAnswer } from '../dhw';
  import { barSpan, type Part } from '../energy-view';
  import { cycleSpan } from '../heating-view';
  import type { Span } from '../period';
  import { bands, type Line } from '../lib/charts';
  import { api, at, css, dateTime, duration, fmt, nowSec, withUnit } from '../lib/dom';
  import { periodSpan, setPeriod } from '../lib/state';
  import type { EnergyAnswer, StoredEvent } from '../lib/types';

  /**
   * Acqua calda (aroSTOR) and its recirculation pump, from their plugs: figures of the period, the
   * power (bars per day over more than two days), the immersion heater's runs.
   */
  const PARTS: Part[] = [
    { id: 'compressor', label: 'Pompa di calore', color: '--dhw', href: null, value: () => 0 },
    { id: 'heater', label: 'Resistenza elettrica', color: '--warn', href: null, value: () => 0 },
  ];

  /** The answer with the span it was asked for; null: the plug is not configured. */
  let data = $state<{ dhw: DhwAnswer | null; span: Span } | undefined>(undefined);
  let changes = $state<StoredEvent[]>([]);
  let cost = $state<number | null | undefined>(undefined);
  let error = $state<string | null>(null);

  $effect(() => {
    const span = $periodSpan;
    let stale = false;
    error = null;
    cost = undefined;
    const q = `from=${span.from}&to=${span.to}`;
    void (async () => {
      try {
        const response = await fetch(`/api/dhw?${q}`);
        if (response.status === 404) {
          if (!stale) data = { dhw: null, span };
          return;
        }
        const body = (await response.json()) as DhwAnswer & { error?: string };
        if (!response.ok) throw new Error(body.error ?? response.statusText);
        const events = await api<StoredEvent[]>(`/api/events?kinds=setting_change&${q}`);
        if (stale) return;
        data = { dhw: body, span };
        changes = events;
      } catch (err) {
        if (!stale) error = (err as Error).message;
      }
    })();
    // The share of the bill: only with SolarEdge and a tariff.
    fetch(`/api/energy?${q}&bucket=day`)
      .then(async (r) => (r.ok ? ((await r.json()) as EnergyAnswer) : null))
      .then(
        (e) => !stale && (cost = e?.totals.eur ? e.totals.eur.hotWater : null),
        () => !stale && (cost = null),
      );
    return () => {
      stale = true;
    };
  });

  const dhw = $derived(data?.dhw ?? null);
  const s = $derived(dhw?.summary ?? null);
  const days = $derived(data ? (Math.min(data.span.to, nowSec()) - data.span.from) / 86_400 : 0);
  const quarter = $derived(dhw?.series.resolution === 'quarter');
  const runs = $derived(dhw?.recirc?.summary.runs ?? []);
  const power = $derived.by(() => {
    if (!dhw) return null;
    const gapped = withGaps(dhw.series.ts, dhw.series.powerW, quarter ? 1800 : 180);
    return { ts: gapped.ts, values: { power: gapped.values }, resolution: 'raw' as const };
  });
  const lines = $derived<Line[]>([{ key: 'power', name: 'aroSTOR', color: '--dhw', digits: 0, ...(quarter ? { stepped: true } : {}) }]);
  const plugins = $derived(runs.length > 0 ? [bands(runs, css('--recirc'))] : []);
  // Days without readings (before the plug was installed) are left out, never drawn as zero.
  const dayBars = $derived(
    (dhw?.days ?? []).filter((d) => d.coverage > 0).map((d) => ({ ts: d.ts, values: [Math.max(0, d.kwh - d.heaterKwh), d.heaterKwh], line: null })),
  );
  /** Days of readings in the period: kWh per day rests on these, not on the period's length. */
  const coveredDays = $derived(s ? days * s.coverage : 0);
  const heaterRuns = $derived([...(s?.heater.runs ?? [])].reverse());
  const longest = $derived(longestRun(runs));
  const notes = $derived.by(() => {
    if (!dhw || !s) return [];
    const out: string[] = [];
    if (s.coverage < 0.9) out.push(`Letture per il ${fmt(s.coverage * 100, 0)}% del periodo: i totali sono parziali.`);
    const f = dhw.status.failuresInARow;
    if (f > 0) out.push(`La presa dell'aroSTOR non risponde da ${f} ${f === 1 ? 'minuto' : 'minuti'}${dhw.status.lastError ? ` (${dhw.status.lastError})` : ''}.`);
    const rf = dhw.recirc?.status.failuresInARow ?? 0;
    if (rf > 0) out.push(`La presa del ricircolo non risponde da ${rf} ${rf === 1 ? 'minuto' : 'minuti'}.`);
    return out;
  });
</script>

{#if error}
  <p class="empty-note">Errore: {error}</p>
{:else if data && dhw === null}
  <p class="empty-note">Presa dell'acqua calda non configurata.</p>
{:else if dhw && s && data}
  <section aria-labelledby="dhw-title">
    <h2 id="dhw-title">Acqua calda (aroSTOR)</h2>
    <div class="cards totals">
      <Card
        label="Energia"
        value={withUnit(s.kwh, 'kWh', s.kwh < 10 ? 2 : 1)}
        sub={coveredDays >= 1 ? `${fmt(s.kwh / coveredDays, 2)} kWh al giorno${s.coverage < 0.95 ? `, su ${fmt(coveredDays, 1)} giorni di letture` : ''}` : undefined}
        tone="electric"
      />
      {#if cost !== null}
        <Card label="Spesa attribuita" value={cost === undefined ? '…' : euro(cost, 2)} sub={cost === undefined ? 'in calcolo' : 'IVA inclusa'} href="#/energia" />
      {/if}
      <Card
        label="Cicli del compressore"
        value={String(s.cycles.count)}
        sub={s.cycles.avgSec === null ? undefined : `durata media ${duration(s.cycles.avgSec)} · più lungo ${duration(s.cycles.maxSec)}`}
      />
      <Card
        label="Resistenza elettrica"
        value={s.heater.starts === 0 ? 'mai accesa' : `${s.heater.starts} ${s.heater.starts === 1 ? 'accensione' : 'accensioni'}`}
        sub={s.heater.starts === 0 ? 'sopra 1,2 kW nel periodo' : `${duration(s.heater.sec)} · ≈ ${fmt(s.heater.kwh, 2)} kWh`}
        tone={s.heater.starts > 0 ? 'warn' : undefined}
      />
      <Card label="In attesa" value={withUnit(s.standbyW, 'W', 1)} sub="potenza a compressore fermo" />
      {#if dhw.recirc}
        {@const r = dhw.recirc.summary}
        <Card
          label="Ricircolo"
          value={`${r.starts} ${r.starts === 1 ? 'avvio' : 'avvii'}`}
          sub={r.starts === 0
            ? 'nessun avvio nel periodo'
            : [`${duration(r.sec)} in tutto`, r.kwh < 0.1 ? `≈ ${fmt(r.kwh * 1000, 0)} Wh` : `≈ ${fmt(r.kwh, 2)} kWh`, ...(longest > RECIRC_LONG_SEC ? [`⚠ il più lungo ${duration(longest)}`] : [])].join(' · ')}
          tone={longest > RECIRC_LONG_SEC ? 'warn' : undefined}
        />
      {/if}
      {#if dhw.status.lastReading && dhw.status.lastReadingTs !== null}
        {@const last = dhw.status.lastReading}
        <Card
          label="Ultima lettura"
          value={withUnit(last.powerW, 'W', 0)}
          sub={`${at(dhw.status.lastReadingTs)} · ${fmt(last.voltageV, 1)} V`}
          tone={last.powerW >= 150 ? 'on' : undefined}
        />
      {/if}
    </div>
    {#if notes.length > 0}
      <p class="hint">{notes.join(' ')}</p>
    {/if}
  </section>

  <section aria-labelledby="dhw-chart-title">
    {#if dhw.days}
      <h2 id="dhw-chart-title">Per giorno</h2>
      <StackedBars
        bars={dayBars}
        parts={PARTS}
        bucket="day"
        unit="kWh"
        digits={2}
        label="Energia dello scaldacqua, pompa di calore e resistenza"
        onopen={(ts) => setPeriod(barSpan(ts, 'day'))}
      />
      <p class="hint">Tocca un giorno per vederne la potenza minuto per minuto.</p>
    {:else if power}
      <h2 id="dhw-chart-title">Potenza assorbita (W)</h2>
      <TimeChart id="chart-dhw" {lines} series={power} span={data.span} {changes} {plugins} />
      {#if runs.length > 0}
        <p class="hint">Le fasce colorate indicano quando gira la pompa di ricircolo.</p>
      {/if}
    {/if}
  </section>

  <section aria-labelledby="heater-title">
    <h2 id="heater-title">Accensioni della resistenza</h2>
    {#if heaterRuns.length === 0}
      <p class="hint">Nessuna accensione nel periodo.</p>
    {:else}
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Inizio</th><th>Durata</th><th>kWh della resistenza</th></tr>
          </thead>
          <tbody>
            {#each heaterRuns as h (h.start)}
              <tr>
                <td><button type="button" class="open" onclick={() => setPeriod(cycleSpan(h.start, h.end))}>{dateTime.format(new Date(h.start * 1000))}</button></td>
                <td>{duration(h.end - h.start)}</td>
                <td>{fmt(h.kwh, 2)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <p class="hint">Tocca un'accensione per vederla nel grafico. I kWh sono quelli della sola resistenza, senza il compressore.</p>
    {/if}
  </section>
{:else}
  <p class="empty-note">Caricamento…</p>
{/if}

<style>
  .open {
    font: inherit;
    color: var(--accent);
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
    text-align: left;
  }
</style>
