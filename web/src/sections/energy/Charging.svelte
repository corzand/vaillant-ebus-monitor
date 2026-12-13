<script lang="ts">
  import { euro } from '../../cost';
  import { api, duration, fmt } from '../../lib/dom';
  import { periodSpan, setPeriod } from '../../lib/state';
  import type { ChargingAnswer } from '../../lib/types';

  /** The cars' charging sessions of the period, one car or all; a session opens its own span. */
  let { car }: { car: string | null } = $props();

  let data = $state<ChargingAnswer | null>(null);
  let error = $state<string | null>(null);

  $effect(() => {
    const span = $periodSpan;
    let stale = false;
    error = null;
    api<ChargingAnswer>(`/api/charging?from=${span.from}&to=${span.to}`)
      .then((answer) => {
        if (!stale) data = answer;
      })
      .catch((err: Error) => {
        if (!stale) error = err.message;
      });
    return () => {
      stale = true;
    };
  });

  const sessions = $derived((data?.sessions ?? []).filter((s) => car === null || s.car === car));
  const kwh = $derived(sessions.reduce((a, s) => a + s.kwh, 0));
  const eur = $derived(sessions.some((s) => s.eur !== null) ? sessions.reduce((a, s) => a + (s.eur ?? 0), 0) : null);
  const day = new Intl.DateTimeFormat('it-IT', { weekday: 'short', day: 'numeric', month: 'short' });
  const time = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });

  function open(s: { start: number; end: number }): void {
    setPeriod({ from: s.start - 3600, to: s.end + 3600 });
    location.hash = '#/energia';
  }
</script>

<section aria-labelledby="charging-title">
  <p class="back"><a href="#/energia">‹ Energia e spesa</a></p>
  <h2 id="charging-title">Ricariche{car ? ` ${car}` : ''}</h2>
  {#if data && data.cars.length > 1}
    <div class="chips" role="group" aria-label="Auto">
      <a href="#/energia/ricariche" aria-current={car === null ? 'true' : undefined}>Tutte</a>
      {#each data.cars as c (c)}
        <a href="#/energia/ricariche?auto={encodeURIComponent(c)}" aria-current={car === c ? 'true' : undefined}>{c}</a>
      {/each}
    </div>
  {/if}
  {#if error}
    <p class="empty-note">Errore: {error}</p>
  {:else if !data}
    <p class="empty-note">Caricamento…</p>
  {:else if sessions.length === 0}
    <p class="empty-note">Nessuna ricarica nel periodo.</p>
  {:else}
    <p class="hint">
      {sessions.length === 1 ? '1 ricarica' : `${sessions.length} ricariche`} · {fmt(kwh)} kWh{eur !== null ? ` · ${euro(eur, 2)} di energia dalla rete` : ''}. Tocca
      una ricarica per vederla nel grafico.
    </p>
    <ul class="sessions">
      {#each sessions as s (`${s.car}|${s.start}`)}
        <li>
          <button type="button" onclick={() => open(s)}>
            <span class="when">{day.format(new Date(s.start * 1000))}, {time.format(new Date(s.start * 1000))}–{time.format(new Date(s.end * 1000))}</span>
            <span class="what"
              >{#if car === null}<strong>{s.car}</strong> · {/if}{fmt(s.kwh)} kWh in {duration(s.end - s.start)}{s.eur !== null ? ` · ${euro(s.eur, 2)}` : ''}{s.certainty ===
              'uncertain'
                ? ' · auto incerta'
                : ''}</span
            >
          </button>
        </li>
      {/each}
    </ul>
    <p class="hint">
      Ricariche riconosciute dal profilo dei consumi. La spesa è la parte della ricarica nel costo dei quarti d'ora presi dalla rete: con il fotovoltaico o le
      batterie che la coprono costa meno.
    </p>
  {/if}
</section>

<style>
  .back {
    margin: 0 0 6px;
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 10px;
  }

  .chips a {
    padding: 4px 12px;
    border: 1px solid var(--border);
    border-radius: 999px;
    color: var(--text);
    text-decoration: none;
  }

  .chips a[aria-current='true'] {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  .sessions {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .sessions button {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    text-align: left;
    background: none;
    border: 0;
    border-bottom: 1px solid var(--border);
    border-radius: 0;
    padding: 10px 2px;
  }

  .sessions button:hover {
    background: color-mix(in srgb, var(--accent) 6%, transparent);
  }

  .when {
    font-weight: 600;
  }

  .what {
    color: var(--muted);
    font-size: 0.9rem;
  }
</style>
