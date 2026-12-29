<script lang="ts">
  import Card from '../../components/Card.svelte';
  import StackedBars from '../../components/StackedBars.svelte';
  import TimeChart from '../../components/TimeChart.svelte';
  import { alignBars, change, comparison, comparisonPoints, cutToData, type Better, type Comparison, type Span } from '../../compare';
  import { BANDS, billSections, euro, monthName } from '../../cost';
  import { asPower, averageKw, axisLabel, barSpan, crumbs, gridShare, partsOf } from '../../energy-view';
  import { seasonStart } from '../../period';
  import { api, dateTime, fmt, nowSec, withUnit } from '../../lib/dom';
  import { compareSpanStore, periodSpan, setPeriod } from '../../lib/state';
  import type { EnergyAnswer, StoredEvent } from '../../lib/types';

  let data = $state<EnergyAnswer | null | undefined>(undefined);
  let changes = $state<StoredEvent[]>([]);
  let error = $state<string | null>(null);
  let unit = $state<'kwh' | 'eur'>('kwh');
  /** The period compared with, cut to the data of this one (SolarEdge is late); null: none, or still loading. */
  let other = $state<{ data: EnergyAnswer | null; span: Span } | null>(null);

  // Each new span loads again; a late answer for an older span is dropped.
  $effect(() => {
    const span = $periodSpan;
    const cmp = $compareSpanStore;
    let stale = false;
    error = null;
    other = null;
    void (async () => {
      try {
        const response = await fetch(`/api/energy?from=${span.from}&to=${span.to}`);
        const body = response.status === 404 ? null : ((await response.json()) as EnergyAnswer & { error?: string });
        if (body && !response.ok) throw new Error(body.error ?? response.statusText);
        const events = await api<StoredEvent[]>(`/api/events?kinds=setting_change&from=${span.from}&to=${span.to}`);
        if (stale) return;
        data = body;
        changes = events;
        // The same API on the period compared with, the same bars.
        if (cmp && body) {
          const c = cutToData(cmp, span, body.until);
          const r = await fetch(`/api/energy?from=${c.from}&to=${c.to}&bucket=${body.bucket}`);
          const before = r.ok ? ((await r.json()) as EnergyAnswer) : null;
          if (!stale) other = { data: before, span: c };
        }
      } catch (err) {
        if (!stale) error = (err as Error).message;
      }
    })();
    return () => {
      stale = true;
    };
  });

  const parts = $derived(data ? partsOf(data.cars, data.waterHeater, data.radiator) : []);
  const showEur = $derived(unit === 'eur' && Boolean(data?.cost));
  /** Quarters and hours in average kW, days and months in kWh (energy-view.ts). */
  const power = $derived(Boolean(data && asPower(data.bucket)) && !showEur);
  const barValue = (b: EnergyAnswer['bars'][number], p: (typeof parts)[number]) =>
    showEur ? (b.eur ? p.value(b.eur) : 0) : power ? averageKw(p.value(b.kwh), b.quarters) : p.value(b.kwh);
  const bars = $derived(
    (data?.bars ?? [])
      .filter((b) => b.quarters > 0)
      .map((b) => ({
        ts: b.ts,
        values: parts.map((p) => barValue(b, p)),
        line: showEur || b.pvQuarters === 0 ? null : power ? averageKw(b.pvKwh, b.pvQuarters) : b.pvKwh,
      })),
  );
  /** kWh of each part over the span, from the bars (the same quarters as the chart). */
  const partKwh = $derived(parts.map((p) => (data?.bars ?? []).reduce((sum, b) => sum + p.value(b.kwh), 0)));
  const path = $derived(crumbs($periodSpan, seasonStart(nowSec())));
  const pct = (part: number, whole: number) => (whole > 0 ? `${fmt((part / whole) * 100, 0)}%` : '—');

  const t = $derived(data?.totals);
  const cost = $derived(data?.cost ?? null);
  const expected = $derived(Math.max(1, Math.floor((Math.min($periodSpan.to, nowSec()) - $periodSpan.from) / 900)));

  /** The other period when it has data; null: none (never compared as zeros). */
  const o = $derived(other?.data && other.data.totals.complete > 0 ? other.data : null);
  const kwhText = (v: number) => withUnit(v, 'kWh');
  const euroText = (v: number) => euro(v, 2);
  /** A figure against the other period; undefined while there is no comparison (or it loads). */
  function vs(now: number | null, before: (d: EnergyAnswer) => number | null, better: Better, format: (v: number) => string, minBase?: number): Comparison | undefined {
    if (!$compareSpanStore || !other) return undefined;
    return comparison(now, o ? before(o) : null, better, format, minBase);
  }
  const selfSufficiency = (d: EnergyAnswer) => (d.totals.houseKwh > 0 ? (d.totals.houseKwh - d.totals.importKwh) / d.totals.houseKwh : null);
  const otherPartKwh = $derived(o ? parts.map((p) => o.bars.reduce((sum, b) => sum + p.value(b.kwh), 0)) : null);
  const otherBars = $derived(
    o && other && data
      ? alignBars(
          bars,
          $periodSpan.from,
          o.bars
            .filter((b) => b.quarters > 0)
            .map((b) => ({ ts: b.ts, value: parts.reduce((sum, p) => sum + barValue(b, p), 0) })),
          other.span.from,
          data.bucket,
        )
      : undefined,
  );
  const otherCoverage = $derived(other?.data ? other.data.totals.complete / Math.max(1, Math.floor((other.span.to - other.span.from) / 900)) : null);

  function open(ts: number): void {
    if (data) setPeriod(barSpan(ts, data.bucket));
  }
</script>

{#if error}
  <p class="empty-note">Errore: {error}</p>
{:else if data === null}
  <p class="empty-note">Fotovoltaico non configurato: questa sezione usa i dati SolarEdge.</p>
{:else if data && t}
  <section aria-labelledby="energy-title">
    <h2 id="energy-title">Casa e fotovoltaico</h2>
    {#if t.complete > 0}
      <div class="cards totals">
        <Card
          label="Consumo casa"
          value={withUnit(t.houseKwh, 'kWh')}
          sub="media {withUnit(t.houseKwh / (t.complete / 4), 'kW', 2)}"
          compare={vs(t.houseKwh, (d) => d.totals.houseKwh, 'lower', kwhText)}
        />
        {#if cost && cost.last}
          <Card
            label="Spesa del periodo"
            value={euro(cost.totalEur, 2)}
            sub="IVA inclusa · {euro(cost.variableEur, 2)} di energia"
            href="#spesa"
            compare={vs(cost.totalEur, (d) => d.cost?.totalEur ?? null, 'lower', euroText, 0.01)}
          />
        {/if}
        <Card
          label="Produzione fotovoltaico"
          value={withUnit(t.pvKwh, 'kWh')}
          sub={t.pvKwh > 0 ? `usata in casa ${pct(t.pvKwh - t.exportKwh, t.pvKwh)}` : undefined}
          compare={vs(t.pvKwh, (d) => d.totals.pvKwh, 'none', kwhText, 0.1)}
        />
        <Card
          label="Autosufficienza"
          value={pct(t.houseKwh - t.importKwh, t.houseKwh)}
          sub="consumo coperto da fotovoltaico e batterie"
          compare={$compareSpanStore && other ? comparisonPoints(data ? selfSufficiency(data) : null, o ? selfSufficiency(o) : null, 'higher') : undefined}
        />
        <Card label="Dalla rete" value={withUnit(t.importKwh, 'kWh')} sub="verso la rete {withUnit(t.exportKwh, 'kWh')}" compare={vs(t.importKwh, (d) => d.totals.importKwh, 'lower', kwhText)} />
        <Card label="Batterie" value={t.lastSoe === null ? '—' : `${fmt(t.lastSoe * 100, 0)}%`} sub="caricate {fmt(t.chargeKwh)} · scaricate {fmt(t.dischargeKwh)} kWh" />
      </div>
    {/if}

    <div class="chart-head">
      {#if path.length > 1}
        <nav class="crumbs" aria-label="Percorso nel tempo">
          {#each path as step, i (step.label)}
            {#if i > 0}<span aria-hidden="true">›</span>{/if}
            {#if i < path.length - 1}
              <button type="button" class="crumb" onclick={() => setPeriod(step.span === 'season' ? { preset: 'season' } : step.span)}>{step.label}</button>
            {:else}
              <span class="here">{step.label}</span>
            {/if}
          {/each}
        </nav>
      {:else}
        <h3>Consumi della casa</h3>
      {/if}
      {#if cost}
        <div class="toggle" role="group" aria-label="Unità">
          <button type="button" aria-pressed={unit === 'kwh'} onclick={() => (unit = 'kwh')}>kWh</button>
          <button type="button" aria-pressed={unit === 'eur'} onclick={() => (unit = 'eur')}>€</button>
        </div>
      {/if}
    </div>
    <StackedBars
      {bars}
      {parts}
      bucket={data.bucket}
      unit={showEur ? '€' : power ? 'kW' : 'kWh'}
      digits={showEur ? 2 : 1}
      axisLabel={axisLabel(data.bucket, showEur)}
      lineLabel={showEur ? undefined : 'Produzione FV'}
      compare={otherBars}
      onopen={open}
    />
    <p class="hint">
      Tocca una barra per vederne il dettaglio e aprirla: il suo intervallo diventa il periodo di tutte le sezioni. {showEur
        ? 'In euro: la spesa per l’energia presa dalla rete, divisa quarto d’ora per quarto d’ora in proporzione ai consumi; le quote fisse non sono comprese.'
        : power
          ? 'Sotto il giorno la scala è sempre in kWh all’ora (kW medi), anche quando ogni barra è un quarto d’ora: una ricarica a 3,6 kW fa una barra alta 3,6, anche se in un quarto d’ora consuma 0,9 kWh. La linea è la produzione del fotovoltaico.'
          : 'La linea è la produzione del fotovoltaico.'}
    </p>

    <h3>Chi consuma</h3>
    <div class="table-wrap">
      <table class="parts">
        <thead>
          <tr>
            <th>Parte</th><th>kWh</th><th><abbr title="della casa">%</abbr></th><th><abbr title="quota dei suoi kWh presa dalla rete">Rete</abbr></th>{#if t.eur}<th><abbr title="spesa per l'energia">€</abbr></th>{/if}{#if $compareSpanStore && other}<th
                ><abbr title="kWh rispetto al periodo di confronto">Δ</abbr></th
              >{/if}
          </tr>
        </thead>
        <tbody>
          {#each parts as part, i (part.id)}
            {@const fromGrid = gridShare(part.value(t.grid), partKwh[i] ?? 0)}
            <tr>
              <td>
                <span class="swatch" style="background: var({part.color})"></span>
                {#if part.href}<a href={part.href}>{part.label} ›</a>{:else}{part.label}{/if}
              </td>
              <td>{fmt(partKwh[i] ?? 0)}</td>
              <td>{pct(partKwh[i] ?? 0, t.houseKwh)}</td>
              <td>{fromGrid === null ? '—' : pct(fromGrid, 1)}</td>
              {#if t.eur}<td>{fmt(part.value(t.eur), 2)}</td>{/if}
              {#if $compareSpanStore && other}<td>{change(partKwh[i] ?? 0, otherPartKwh?.[i] ?? null, 0.1) ?? '—'}</td>{/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <p class="hint">
      "Rete" è la quota dei kWh di ogni parte presa dalla rete; il resto viene da fotovoltaico e batterie.{#if t.eur}
        {' '}La spesa conta solo quella: a parità di kWh, spende meno chi consuma quando c'è il sole o la batteria è carica.{/if}
    </p>
    {#if data.cars.length > 0}
      <p class="hint">
        Le ricariche sono riconosciute dal profilo dei consumi, tolti le pompe di calore e gli altri consumi misurati. L'auto si deduce soprattutto dall'energia della ricarica: una
        batteria più piccola si riempie più spesso; è incerta vicino al suo limite.
        {#each data.cars as car (car)}
          {@const c = t.cars[car]}
          {#if c && c.uncertainKwh >= 0.5}{car}: {fmt(c.uncertainKwh)} kWh con auto incerta. {/if}
        {/each}
        <a href="#/energia/ricariche">Tutte le ricariche ›</a>
      </p>
    {/if}

    <p class="hint">
      {#if !data.status.authorized}
        Collegamento a SolarEdge non autorizzato: <a href="/solaredge/authorize">autorizza l'accesso a SolarEdge</a>.
      {/if}
      {#if $compareSpanStore && other}
        {#if o === null}
          Nessun dato del fotovoltaico nel periodo di confronto.
        {:else if otherCoverage !== null && otherCoverage < 0.9}
          Il periodo di confronto ha il bilancio completo per il {fmt(otherCoverage * 100, 0)}% del tempo: il confronto è parziale.
        {/if}
        {#if data.until !== null && data.until < $periodSpan.to - 900}
          Il periodo di confronto è tagliato alla stessa durata dei dati arrivati da SolarEdge.
        {/if}
      {/if}
      {#if t.complete < expected * 0.9}
        {t.complete === 0 ? 'Nessun dato del fotovoltaico nel periodo.' : `Bilancio completo per il ${fmt(Math.min(1, t.complete / expected) * 100, 0)}% del periodo: i totali sono parziali.`}
      {/if}
      {#if data.status.gridCorrection}
        Prelievo e immissione sono corretti: il contatore di rete di SolarEdge segna il {fmt(data.status.gridCorrection.scale * 100, 0)}% dell'energia reale (verificato
        sul contatore del distributore){data.status.gridCorrection.until ? `, fino al ${dateTime.format(new Date(data.status.gridCorrection.until * 1000))}` : ''}.
      {/if}
      {#if data.status.lastUpdate !== null}
        I dati arrivano da SolarEdge ogni 2 ore circa (ultimo aggiornamento {dateTime.format(new Date(data.status.lastUpdate * 1000))}).
      {/if}
      {#if data.status.lastError}Ultimo errore: {data.status.lastError}.{/if}
    </p>
  </section>

  {#if cost}
    <section id="spesa" aria-labelledby="cost-title">
      <h2 id="cost-title">Spesa elettrica</h2>
      {#if cost.last && cost.from !== null && cost.to !== null && cost.rates}
        {@const days = (cost.to - cost.from) / 86_400}
        {@const bands = BANDS.filter((b) => cost.bands[b].kwh > 0).map((b) => `${b} ${fmt((cost.bands[b].kwh / cost.importKwh) * 100, 0)}%`).join(' · ')}
        <div class="cards totals">
          <Card
            label="Spesa del periodo"
            value={euro(cost.totalEur, 2)}
            sub="IVA inclusa · {euro(cost.totalEur / Math.max(days, 1 / 96), 2)} al giorno{cost.exportEur !== null && cost.exportEur >= 0.005
              ? ` · al netto dell'immissione ${euro(cost.totalEur - cost.exportEur, 2)}`
              : ''}"
          />
          <Card
            label="Energia dalla rete"
            value={euro(cost.variableEur, 2)}
            sub="{fmt(cost.importKwh, cost.importKwh < 10 ? 2 : 0)} kWh{cost.importKwh > 0 ? ` a ${euro(cost.variableEur / cost.importKwh, 3)}/kWh tutto compreso` : ''}{bands
              ? ` · ${bands}`
              : ''}"
          />
          <Card label="Quote fisse e potenza" value={euro(cost.fixedEur, 2)} sub="{euro(cost.rates.fixedEurPerDay, 2)} al giorno, qualunque sia il consumo" />
          {#if cost.exportEur !== null}
            <Card
              label="Valore dell'immissione"
              value={euro(cost.exportEur, 2)}
              sub="{fmt(cost.exportKwh, cost.exportKwh < 10 ? 2 : 0)} kWh immessi{cost.rates.exportEurPerKwh ? ` a ${euro(cost.rates.exportEurPerKwh.F1, 3)}/kWh` : ''} · non tolto dalla spesa"
            />
          {/if}
          <Card
            label="Ultimo quarto d'ora"
            value={euro(cost.last.eur, 3)}
            sub="{new Date(cost.last.ts * 1000).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })} · {cost.last.importKwh > 0
              ? `${fmt(cost.last.importKwh, 2)} kWh dalla rete in ${cost.last.band} · al ritmo di ${euro(cost.last.eur * 4, 2)}/h`
              : 'niente dalla rete: la casa va a fotovoltaico e batterie'}"
          />
          <Card label="Offerte" value="Confronta ›" sub="l'ultima scansione settimanale del Portale Offerte" href="#/energia/offerte" />
        </div>
        <details>
          <summary>Voci come in bolletta</summary>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Voce</th><th>Euro</th></tr></thead>
              <tbody>
                {#each [...billSections(cost.items), { label: 'Totale', eur: cost.totalEur }] as s (s.label)}
                  <tr><td>{s.label}</td><td>{euro(s.eur, 2)}</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        </details>
        <p class="hint">
          Spesa dal {dateTime.format(new Date(cost.from * 1000))} alle {dateTime.format(new Date(cost.to * 1000))}, l'ultimo quarto d'ora arrivato da SolarEdge. Prezzi in
          vigore: {BANDS.every((b) => Math.abs(cost.rates!.eurPerKwh[b] - cost.rates!.eurPerKwh.F1) < 1e-9)
            ? `${euro(cost.rates.eurPerKwh.F1, 4)}/kWh`
            : BANDS.map((b) => `${b} ${euro(cost.rates!.eurPerKwh[b], 4)}/kWh`).join(', ')} tutto compreso (energia, dispacciamento, trasporto, oneri di sistema, accise e IVA)
          e {euro(cost.rates.fixedEurPerDay, 2)} al giorno di quote fisse e potenza.
          {#if cost.regulatedUntil}
            Dispacciamento, trasporto e oneri di sistema sono i valori pubblicati da ARERA ogni mese, fino a {monthName(cost.regulatedUntil)}; per i mesi dopo vale l'ultimo.
          {/if}
        </p>
      {:else}
        <p class="hint">Nessun quarto d'ora con prelievo noto e tariffa configurata nel periodo.</p>
      {/if}
      {#if cost.tariffFrom !== null && $periodSpan.from < cost.tariffFrom}
        <p class="hint">
          La tariffa è configurata dal {new Date(cost.tariffFrom * 1000).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}: prima la
          spesa non è calcolata.
        </p>
      {/if}
    </section>
  {/if}

  <section aria-labelledby="tech-title">
    <details>
      <summary><h2 id="tech-title">Batterie, dettagli</h2></summary>
      <TimeChart
        id="chart-battery"
        lines={[{ key: 'soe', name: 'Batterie', color: '--battery', digits: 0 }]}
        series={{ ts: data.bars.map((b) => b.ts), values: { soe: data.bars.map((b) => (b.soe === null ? null : b.soe * 100)) }, resolution: 'raw' }}
        span={$periodSpan}
        {changes}
        yRange={[0, 100]}
      />
      <p class="hint">
        Stato di carica medio di ogni barra. Nel periodo caricate {fmt(t.chargeKwh)} kWh e scaricate {fmt(t.dischargeKwh)} kWh; la scarica è misurata dal lato
        della batteria.
      </p>
    </details>
  </section>
{:else}
  <p class="empty-note">Caricamento…</p>
{/if}

<style>
  .chart-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin: 16px 0 6px;
  }

  .chart-head h3 {
    margin: 0;
  }

  .crumbs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    font-size: 0.9rem;
    color: var(--muted);
  }

  .crumb {
    padding: 2px 6px;
    background: none;
    border: 0;
    color: var(--accent);
  }

  .here {
    font-weight: 600;
    color: var(--text);
  }

  .toggle {
    display: flex;
    gap: 4px;
    flex: none;
  }

  .parts td:first-child a {
    color: inherit;
  }

  .parts td:first-child {
    white-space: normal;
  }

  .parts th,
  .parts td {
    padding: 6px 6px;
  }

  /* Six columns with the comparison: they have to fit a 360 px screen. */
  @media (max-width: 640px) {
    .parts th,
    .parts td {
      padding: 6px 4px;
    }
  }

  abbr {
    text-decoration: none;
  }

  .swatch {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 2px;
    margin-right: 6px;
  }

  details > summary {
    cursor: pointer;
    color: var(--accent);
    margin: 12px 0 4px;
  }

  details > summary h2 {
    display: inline;
    color: var(--text);
  }
</style>
