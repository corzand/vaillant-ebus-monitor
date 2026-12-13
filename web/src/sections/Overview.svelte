<script lang="ts">
  import { onMount } from 'svelte';
  import Card from '../components/Card.svelte';
  import StackedBars from '../components/StackedBars.svelte';
  import { partsOf } from '../energy-view';
  import { api, at, dateTime, fmt, withUnit } from '../lib/dom';
  import { setPeriod } from '../lib/state';
  import type { OverviewAnswer } from '../lib/types';
  import { euroShort, heatPumpToday, kwh, problemView, versus } from '../overview-view';
  import { describe } from './events';

  /**
   * Panoramica: is everything in order, what runs now, today against yesterday at the same time,
   * the last 24 hours, offers and the latest events. One answer from the server, every minute.
   */
  let data = $state<OverviewAnswer | undefined>(undefined);
  let error = $state<string | null>(null);

  async function load(): Promise<void> {
    try {
      data = await api<OverviewAnswer>('/api/overview');
      error = null;
    } catch (err) {
      error = (err as Error).message;
    }
  }

  onMount(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  });

  const values = $derived(data?.process?.values ?? {});
  const v = (key: string): number | null => values[key] ?? null;
  const running = $derived((v('compressorModulation') ?? 0) > 0 || (v('electricPower') ?? 0) > 0.05);
  const problems = $derived(data ? data.problems.map((p) => problemView(p, data!.now, at)) : []);
  const heat = $derived(data ? heatPumpToday(data.heatPump.today, data.heatPump.yesterday) : null);
  const house = $derived(data?.house ?? null);
  const parts = $derived(data ? partsOf(data.cars, data.waterHeater) : []);
  const bars = $derived(
    (data?.last24h?.bars ?? [])
      .filter((b) => b.quarters > 0)
      .map((b) => ({ ts: b.ts, values: parts.map((p) => p.value(b.kwh)), line: b.pvQuarters === 0 ? null : b.pvKwh })),
  );
  const offers = $derived(data?.offers ?? null);

  /** Water heater: the plug's power says what it is doing (src/tuya/summary.ts thresholds). */
  const dhwState = (w: number | null): string => (w === null ? 'nessuna lettura' : w >= 1200 ? 'resistenza accesa' : w >= 150 ? 'compressore in funzione' : `in attesa, ${fmt(w, 0)} W`);

  /** The chart opens Energia on the last 24 hours. */
  function openDay(e: MouseEvent): void {
    e.preventDefault();
    setPeriod({ preset: '1' });
    location.hash = '#/energia';
  }
</script>

{#if error && !data}
  <p class="empty-note">Errore: {error}</p>
{:else if data}
  <section aria-labelledby="state-title" class="state">
    <h2 id="state-title" class="sr-only">Stato</h2>
    {#if problems.length === 0}
      <p class="all-good"><span class="dot" aria-hidden="true"></span>Tutto regolare{data.process?.ts ? ` · ultima lettura alle ${at(data.process.ts)}` : ''}</p>
    {:else}
      <ul class="problems">
        {#each problems as p, i (i)}
          <li><a class={p.tone} href={p.href}>{p.text} <span aria-hidden="true">›</span></a></li>
        {/each}
      </ul>
    {/if}
  </section>

  <section aria-labelledby="now-title">
    <h2 id="now-title">Adesso</h2>
    <div class="cards totals">
      <Card
        label="Pompa di calore"
        value={running ? withUnit(v('electricPower'), 'kW', 2) : 'Ferma'}
        sub={`mandata ${withUnit(v('flowTemp'), '°C')}${running ? ` · modulazione ${withUnit(v('compressorModulation'), '%', 0)}` : ''}`}
        tone={running ? 'on' : undefined}
        href="#/riscaldamento"
      />
      {#if data.dhw}
        <Card
          label="Acqua calda"
          value={data.dhw.powerW !== null && data.dhw.powerW >= 150 ? withUnit(data.dhw.powerW / 1000, 'kW', 2) : 'Ferma'}
          sub={dhwState(data.dhw.powerW)}
          tone={data.dhw.powerW !== null && data.dhw.powerW >= 150 ? 'on' : undefined}
          href="#/acqua-calda"
        />
      {/if}
      <Card label="Esterna" value={withUnit(v('outdoorTemp'), '°C')} sub={`aria in ingresso ${withUnit(v('airInletTemp'), '°C')}`} href="#/riscaldamento" />
      {#if house?.lastQuarter}
        {@const q = house.lastQuarter}
        <Card
          label="Casa, {at(q.ts)}–{at(q.ts + 900)}"
          value={q.costEur === null ? withUnit(q.houseKwh * 4, 'kW', 2) : euroShort(q.costEur)}
          sub={`${q.costEur === null ? '' : `media ${fmt(q.houseKwh * 4, 2)} kW · `}rete ${fmt(q.importKwh * 4, 2)} kW${q.pvKwh > 0 ? ` · FV ${fmt(q.pvKwh * 4, 2)} kW` : ''}`}
          href="#/energia"
        />
      {/if}
    </div>
    {#if house?.lastQuarter}
      <p class="hint">I dati della casa arrivano da SolarEdge con circa 2 ore di ritardo: l'ultimo quarto d'ora è quello delle {at(house.lastQuarter.ts)}.</p>
    {/if}
  </section>

  <section aria-labelledby="today-title">
    <h2 id="today-title">Oggi, da mezzanotte alle {at(data.now)}</h2>
    <div class="cards totals">
      {#if heat}
        <Card label={heat.estimate ? 'Pompa di calore, stima' : 'Pompa di calore'} value={heat.value} sub={heat.sub} tone="electric" href="#/riscaldamento" />
      {/if}
      {#if data.dhw}
        <Card label="Acqua calda" value={kwh(data.dhw.todayKwh)} sub={versus(data.dhw.todayKwh, data.dhw.yesterdayKwh, kwh)} href="#/acqua-calda" />
      {/if}
      {#if house?.today && house.yesterday}
        {@const t = house.today}
        {@const y = house.yesterday}
        <Card label="Casa" value={kwh(t.houseKwh)} sub={versus(t.houseKwh, y.houseKwh, kwh)} href="#/energia" />
        {#if t.eur !== null}
          <Card label="Spesa" value={euroShort(t.eur)} sub={versus(t.eur, y.eur, euroShort, 0.05)} href="#/energia" />
        {/if}
        <Card label="Fotovoltaico" value={kwh(t.pvKwh)} sub={versus(t.pvKwh, y.pvKwh, kwh)} href="#/energia" />
        {#if data.cars.length > 0}
          <Card label="Ricariche" value={kwh(t.carsKwh)} sub={versus(t.carsKwh, y.carsKwh, kwh)} href="#/energia/ricariche" />
        {/if}
      {/if}
    </div>
    <p class="hint">
      Ogni numero è confrontato con ieri alla stessa ora.
      {#if house?.until}Casa, spesa, fotovoltaico e ricariche arrivano da SolarEdge: oggi fino alle {at(house.until)}, ieri fino alla stessa ora.{:else if house}I dati di oggi da SolarEdge non sono ancora arrivati.{/if}
      {#if heat?.estimate}La pompa di calore è una stima: compressore più i consumi fissi ricavati dal contatore dei giorni scorsi.{/if}
    </p>
  </section>

  {#if data.last24h}
    <section aria-labelledby="day-title">
      <h2 id="day-title">Ultime 24 ore</h2>
      <a class="chart-link" href="#/energia" onclick={openDay}>
        <StackedBars {bars} {parts} bucket="hour" unit="kWh" digits={2} lineLabel="Fotovoltaico" height={150} still />
        <span class="open">Apri in Energia ›</span>
      </a>
    </section>
  {/if}

  <section aria-labelledby="offers-title">
    <h2 id="offers-title">Offerte</h2>
    {#if offers === null}
      <p class="hint">Nessuna scansione del Portale Offerte finora: parte il venerdì alle 7:30.</p>
    {:else}
      {@const b = offers.best}
      <div class="cards offers">
        <Card
          label="Prezzo fisso, scansione del {dateTime.format(new Date(offers.at * 1000)).split(',')[0]}"
          value={b && b.diff < 0 ? `−${fmt(-b.diff, 0)} € l'anno` : 'Nessuna più conveniente'}
          sub={b
            ? `la migliore: ${b.name}, ${b.diff >= 0 ? '+' : '−'}${fmt(Math.abs(b.pct) * 100, 1)}%${b.withdrawalCharges ? ', con penale di recesso' : ''} · ${offers.compared} confrontate`
            : `${offers.compared} confrontate`}
          tone={b && b.diff < 0 ? 'on' : undefined}
          href="#/energia/offerte"
        />
      </div>
    {/if}
  </section>

  <section aria-labelledby="events-title">
    <h2 id="events-title">Ultimi eventi</h2>
    {#if data.events.length === 0}
      <p class="hint">Nessun evento negli ultimi 30 giorni.</p>
    {:else}
      <ul class="events">
        {#each data.events as e (e.id)}
          <li class="kind-{e.kind}"><time datetime={new Date(e.ts * 1000).toISOString()}>{dateTime.format(new Date(e.ts * 1000))}</time><span>{describe(e)}</span></li>
        {/each}
      </ul>
    {/if}
    <p class="more"><a href="#/eventi">Tutti gli eventi ›</a></p>
  </section>
{:else}
  <p class="empty-note">Caricamento…</p>
{/if}

<style>
  .state {
    padding: 12px 16px;
  }

  .all-good {
    margin: 0;
    font-weight: 600;
  }

  .dot {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--ok);
    margin-right: 8px;
  }

  .problems {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
  }

  .problems a {
    display: block;
    padding: 8px 10px;
    border-radius: 8px;
    border-left: 4px solid;
    color: inherit;
    text-decoration: none;
    font-weight: 600;
  }

  .problems a.bad {
    border-color: var(--bad);
    background: color-mix(in srgb, var(--bad) 10%, transparent);
  }

  .problems a.warn {
    border-color: var(--warn);
    background: color-mix(in srgb, var(--warn) 10%, transparent);
  }

  .offers {
    grid-template-columns: 1fr;
  }

  .offers :global(.value) {
    font-size: 1.15rem;
  }

  .chart-link {
    display: block;
    color: inherit;
    text-decoration: none;
  }

  .open {
    display: block;
    margin-top: 6px;
    color: var(--accent);
    font-size: 0.85rem;
    font-weight: 600;
  }

  .more {
    margin: 8px 0 0;
    font-size: 0.85rem;
  }
</style>
