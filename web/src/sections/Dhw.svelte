<script lang="ts">
  import Card from '../components/Card.svelte';
  import StackedBars from '../components/StackedBars.svelte';
  import TimeChart from '../components/TimeChart.svelte';
  import { alignBars, comparison, type Comparison } from '../compare';
  import { euro } from '../cost';
  import { averageRun, longestRun, RECIRC_LONG_SEC, withGaps, type DhwAnswer } from '../dhw';
  import RecircRoutine from './dhw/RecircRoutine.svelte';
  import { stopLabel } from '../recirc-view';
  import { barSpan, type Part } from '../energy-view';
  import { cycleSpan } from '../heating-view';
  import type { Span } from '../period';
  import { bands, type Line } from '../lib/charts';
  import { api, at, css, dateTime, duration, fmt, nowSec, withUnit } from '../lib/dom';
  import { compareSpanStore, periodSpan, setPeriod } from '../lib/state';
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
  /** The runs of the routine in the period (events recirc_auto): why each one ended. */
  let autoRuns = $state<StoredEvent[]>([]);
  let cost = $state<number | null | undefined>(undefined);
  let error = $state<string | null>(null);
  /** The period compared with; null while there is no comparison or it loads. */
  let other = $state<{ dhw: DhwAnswer | null; span: Span } | null>(null);

  // The same API on the period compared with (the plug is read live: no cut needed).
  $effect(() => {
    const cmp = $compareSpanStore;
    let stale = false;
    other = null;
    if (!cmp) return;
    fetch(`/api/dhw?from=${cmp.from}&to=${cmp.to}`)
      .then(async (r) => (r.ok ? ((await r.json()) as DhwAnswer) : null))
      .then(
        (dhw) => !stale && (other = { dhw, span: cmp }),
        () => {},
      );
    return () => {
      stale = true;
    };
  });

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
        const events = await api<StoredEvent[]>(`/api/events?kinds=setting_change,recirc_auto&${q}`);
        if (stale) return;
        data = { dhw: body, span };
        changes = events.filter((e) => e.kind === 'setting_change');
        autoRuns = events.filter((e) => e.kind === 'recirc_auto');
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
  /** The other period's figures when its plug has readings; never compared as zeros. */
  const o = $derived(other?.dhw && other.dhw.summary.coverage > 0 ? other.dhw : null);
  const oCoveredDays = $derived(o && other ? ((Math.min(other.span.to, nowSec()) - other.span.from) / 86_400) * o.summary.coverage : 0);
  const comparing = $derived(Boolean($compareSpanStore && other));
  const energyVs = $derived<Comparison | undefined>(
    comparing
      ? comparison(coveredDays > 0 && s ? s.kwh / coveredDays : null, o && oCoveredDays > 0 ? o.summary.kwh / oCoveredDays : null, 'lower', (v) => `${fmt(v, 2)} kWh al giorno`)
      : undefined,
  );
  const heaterVs = $derived<Comparison | undefined>(
    comparing && s
      ? o
        ? {
            text:
              o.summary.heater.starts === 0
                ? 'prima nessuna accensione'
                : `${o.summary.heater.starts === 1 ? 'era 1 accensione' : `erano ${o.summary.heater.starts} accensioni`}`,
            tone: s.heater.starts < o.summary.heater.starts ? 'better' : s.heater.starts > o.summary.heater.starts ? 'worse' : 'none',
          }
        : { text: 'nessun dato per il confronto', tone: 'none' }
      : undefined,
  );
  const otherDayBars = $derived(
    o?.days && other && data
      ? alignBars(dayBars, data.span.from, o.days.filter((d) => d.coverage > 0).map((d) => ({ ts: d.ts, value: d.kwh })), other.span.from, 'day')
      : undefined,
  );
  const heaterRuns = $derived([...(s?.heater.runs ?? [])].reverse());
  /** The pipe at the manifold, as a series for the chart (a reading holds until the next one). */
  const pipeSeries = $derived.by(() => {
    const r = dhw?.pipe?.readings;
    if (!r || r.length === 0) return null;
    return { ts: r.map((p) => p.ts), values: { pipe: r.map((p) => p.temp) }, resolution: 'raw' as const };
  });
  const pipeLines: Line[] = [{ key: 'pipe', name: 'Tubo ai collettori', color: '--flow', digits: 1, stepped: true }];
  const longest = $derived(longestRun(runs));
  /** Recirculation runs, newest first; the first ones only until asked (a day has many). */
  const RECIRC_FIRST = 10;
  let allRecirc = $state(false);
  const recircRuns = $derived([...runs].reverse());
  const recircShown = $derived(allRecirc ? recircRuns : recircRuns.slice(0, RECIRC_FIRST));
  /** The routine's run that a run of the plug is (they start within half a minute of each other). */
  const autoOf = (start: number) => autoRuns.find((e) => Math.abs(e.ts - start) <= 30);
  const withAuto = $derived(autoRuns.length > 0);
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
        sub={coveredDays >= 1 || (comparing && coveredDays > 0) ? `${fmt(s.kwh / coveredDays, 2)} kWh al giorno${s.coverage < 0.95 ? `, su ${fmt(coveredDays, 1)} giorni di letture` : ''}` : undefined}
        tone="electric"
        compare={energyVs}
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
        compare={heaterVs}
      />
      <Card label="In attesa" value={withUnit(s.standbyW, 'W', 1)} sub="potenza a compressore fermo" />
      {#if dhw.recirc}
        {@const r = dhw.recirc.summary}
        <Card
          label="Ricircolo"
          value={`${r.starts} ${r.starts === 1 ? 'avvio' : 'avvii'}`}
          sub={r.starts === 0
            ? 'nessun avvio nel periodo'
            : [
                `${duration(r.sec)} in tutto`,
                `durata media ${duration(averageRun(r.runs))}`,
                `${longest > RECIRC_LONG_SEC ? '⚠ ' : ''}la più lunga ${duration(longest)}`,
                r.kwh < 0.1 ? `≈ ${fmt(r.kwh * 1000, 0)} Wh` : `≈ ${fmt(r.kwh, 2)} kWh`,
              ].join(' · ')}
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
    {#if comparing}
      <p class="hint">
        {o === null
          ? 'Nessuna lettura della presa nel periodo di confronto.'
          : 'L’energia si confronta in kWh al giorno di letture, perché le letture dei due periodi possono coprire tempi diversi.'}
      </p>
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
        axisLabel="kWh per giorno"
        compare={otherDayBars}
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

  {#if pipeSeries && data}
    {@const p = dhw.pipe!}
    <section aria-labelledby="pipe-title">
      <h2 id="pipe-title">Tubo dell'acqua calda ai collettori (°C)</h2>
      <TimeChart id="chart-pipe" lines={pipeLines} series={pipeSeries} span={data.span} {plugins} />
      <p class="hint">
        La sonda è fuori dal tubo e legge circa 10 °C meno dell'acqua: conta come cambia. Le fasce colorate sono le accensioni del ricircolo{p.motions
          ? `; movimenti in bagno nel periodo: ${p.motions.length}`
          : ''}{p.status.probe.lastTs !== null ? `. Ultima lettura alle ${at(p.status.probe.lastTs)}` : ''}.
      </p>
    </section>
  {/if}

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

  {#if dhw.recirc}
    <section aria-labelledby="recirc-title">
      <h2 id="recirc-title">Accensioni del ricircolo</h2>
      {#if recircRuns.length === 0}
        <p class="hint">Nessuna accensione nel periodo.</p>
      {:else}
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Inizio</th><th>Durata</th>{#if withAuto}<th>Tubo all'avvio</th><th>Spenta perché</th>{/if}</tr>
            </thead>
            <tbody>
              {#each recircShown as run (run.start)}
                {@const long = run.end - run.start > RECIRC_LONG_SEC}
                <tr class:long>
                  <td><button type="button" class="open" onclick={() => setPeriod(cycleSpan(run.start, run.end))}>{dateTime.format(new Date(run.start * 1000))}</button></td>
                  <td>{long ? '⚠ ' : ''}{duration(run.end - run.start)}</td>
                  {#if withAuto}
                    {@const auto = autoOf(run.start)}
                    <td>{auto ? (auto.data?.['tempStart'] == null ? 'sonda muta' : `${fmt(auto.data['tempStart'] as number, 1)} °C`) : '—'}</td>
                    <td>{auto ? stopLabel(String(auto.data?.['stop'] ?? '')) : 'a mano o da un’altra automazione'}</td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        {#if !allRecirc && recircRuns.length > RECIRC_FIRST}
          <button type="button" class="more" onclick={() => (allRecirc = true)}>Mostra tutte ({recircRuns.length})</button>
        {/if}
        <p class="hint">Oltre i {fmt(RECIRC_LONG_SEC / 60, 0)} minuti un'accensione è segnata con ⚠. Toccane una per vederla nel grafico.</p>
      {/if}
    </section>
    <RecircRoutine />
  {/if}
{:else}
  <p class="empty-note">Caricamento…</p>
{/if}

<style>
  .long td,
  .long .open {
    color: var(--warn);
    font-weight: 600;
  }

  .more {
    margin-top: 8px;
    font: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--accent);
    background: none;
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 12px;
    cursor: pointer;
  }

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
