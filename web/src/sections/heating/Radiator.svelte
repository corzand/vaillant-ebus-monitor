<script lang="ts">
  import Card from '../../components/Card.svelte';
  import StackedBars from '../../components/StackedBars.svelte';
  import TimeChart from '../../components/TimeChart.svelte';
  import { euro } from '../../cost';
  import { withGaps } from '../../dhw';
  import { barSpan, type Part } from '../../energy-view';
  import type { Span } from '../../period';
  import { radiatorState, ROOM_GAP_SEC, roomState, type RadiatorAnswer } from '../../radiator-view';
  import type { Line } from '../../lib/charts';
  import { at, duration, fmt, nowSec, withUnit } from '../../lib/dom';
  import { periodSpan, setPeriod } from '../../lib/state';

  /** The electric radiator, from its Shelly: energy, time spent heating, cost, power (bars per day over more than two days); and the bathroom's temperature. */
  let { cost }: { /** Its share of the bill; undefined while it loads, null without SolarEdge or a tariff. */ cost: number | null | undefined } = $props();

  const PARTS: Part[] = [{ id: 'radiator', label: 'Termosifone elettrico', color: '--radiator', href: null, value: () => 0 }];

  /** The answer with the span it was asked for; null: not configured, the section is not shown. */
  let data = $state<{ answer: RadiatorAnswer; span: Span } | null>(null);
  let error = $state<string | null>(null);

  $effect(() => {
    const span = $periodSpan;
    let stale = false;
    error = null;
    void (async () => {
      try {
        const response = await fetch(`/api/radiator?from=${span.from}&to=${span.to}`);
        if (response.status === 404) {
          if (!stale) data = null;
          return;
        }
        const body = (await response.json()) as RadiatorAnswer & { error?: string };
        if (!response.ok) throw new Error(body.error ?? response.statusText);
        if (!stale) data = { answer: body, span };
      } catch (err) {
        if (!stale) error = (err as Error).message;
      }
    })();
    return () => {
      stale = true;
    };
  });

  const s = $derived(data?.answer.summary ?? null);
  const status = $derived(data?.answer.status ?? null);
  const coveredSec = $derived(data && s ? (Math.min(data.span.to, nowSec()) - data.span.from) * s.coverage : 0);
  const now = $derived(status ? radiatorState(status.failuresInARow > 0 ? null : (status.lastReading?.powerW ?? null), status.lastReading?.on ?? null) : null);
  const quarter = $derived(data?.answer.series.resolution === 'quarter');
  const power = $derived.by(() => {
    if (!data) return null;
    const gapped = withGaps(data.answer.series.ts, data.answer.series.powerW, quarter ? 1800 : 180);
    return { ts: gapped.ts, values: { power: gapped.values }, resolution: 'raw' as const };
  });
  const room = $derived(data?.answer.room ? roomState(data.answer.room.status) : null);
  const roomSeries = $derived.by(() => {
    const r = data?.answer.room?.readings;
    if (!r || r.length === 0) return null;
    const gapped = withGaps(r.map((p) => p.ts), r.map((p) => p.temp), ROOM_GAP_SEC);
    return { ts: gapped.ts, values: { room: gapped.values }, resolution: 'raw' as const };
  });
  const roomLines: Line[] = [{ key: 'room', name: 'Bagno', color: '--thermal', digits: 1, stepped: true }];
  const lines: Line[] = [{ key: 'power', name: 'Termosifone', color: '--radiator', digits: 0 }];
  // Days without readings (before the Shelly was added) are left out, never drawn as zero.
  const dayBars = $derived((data?.answer.days ?? []).filter((d) => d.coverage > 0).map((d) => ({ ts: d.ts, values: [d.kwh], line: null })));
</script>

{#if error}
  <section aria-labelledby="radiator-title">
    <h2 id="radiator-title">Termosifone elettrico</h2>
    <p class="empty-note">Errore: {error}</p>
  </section>
{:else if data && s && status && now}
  <section aria-labelledby="radiator-title">
    <h2 id="radiator-title">Termosifone elettrico</h2>
    {#if s.coverage === 0}
      <p class="hint">Nessuna lettura nel periodo.</p>
    {:else}
      <div class="cards totals">
        <Card label="Energia" value={withUnit(s.kwh, 'kWh', s.kwh < 10 ? 2 : 1)} sub={coveredSec >= 86_400 ? `${fmt((s.kwh / coveredSec) * 86_400, 2)} kWh al giorno` : undefined} tone="electric" />
        {#if cost !== null}
          <Card label="Spesa attribuita" value={cost === undefined ? '…' : euro(cost, 2)} sub={cost === undefined ? 'in calcolo' : 'IVA inclusa'} href="#/energia" />
        {/if}
        <Card
          label="Ha scaldato per"
          value={s.heatingSec === 0 ? 'mai' : duration(s.heatingSec)}
          sub={s.heatingSec === 0 ? undefined : `${fmt((s.heatingSec / coveredSec) * 100, 0)}% del tempo · potenza massima ${fmt(s.maxW, 0)} W`}
        />
        <Card label="Adesso" value={now.value} sub={`${now.sub}${status.lastReadingTs !== null ? ` · ${at(status.lastReadingTs)}` : ''}`} tone={now.heating ? 'on' : undefined} />
        {#if room && data.answer.room}
          <Card
            label="Temperatura del bagno"
            value={room.value}
            sub={room.ok && data.answer.room.status.lastTs !== null ? `sensore Hue · ${at(data.answer.room.status.lastTs)}` : 'il sensore non risponde'}
            tone={room.ok ? undefined : 'warn'}
          />
        {/if}
      </div>
      {#if dayBars.length >= 2}
        <StackedBars
          bars={dayBars}
          parts={PARTS}
          bucket="day"
          unit="kWh"
          digits={2}
          label="Energia del termosifone elettrico"
          axisLabel="kWh per giorno"
          height={150}
          onopen={(ts) => setPeriod(barSpan(ts, 'day'))}
        />
      {:else if power}
        <h3>Potenza assorbita (W)</h3>
        <TimeChart id="chart-radiator" lines={lines.map((l) => (quarter ? { ...l, stepped: true } : l))} series={power} span={data.span} />
      {/if}
    {/if}
    {#if roomSeries}
      <h3>Temperatura del bagno (°C)</h3>
      <TimeChart id="chart-bathroom" lines={roomLines} series={roomSeries} span={data.span} />
    {/if}
    {#if room?.note}
      <p class="hint">{room.note}</p>
    {/if}
    {#if status.failuresInARow > 0}
      <p class="hint">Lo Shelly non risponde da {status.failuresInARow} {status.failuresInARow === 1 ? 'minuto' : 'minuti'}{status.lastError ? ` (${status.lastError})` : ''}.</p>
    {/if}
    {#if s.coverage > 0 && s.coverage < 0.9}
      <p class="hint">Letture per il {fmt(s.coverage * 100, 0)}% del periodo: i totali sono parziali.</p>
    {/if}
  </section>
{/if}
