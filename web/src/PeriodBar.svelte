<script lang="ts">
  import { COMPARE_MODES } from './compare';
  import { fromLocalInput, PRESETS, spanError, toLocalInput, type Preset } from './period';
  import { canGoBack, compareSpanStore, compareStore, goBack, periodSpan, periodStore, setCompare, setPeriod } from './lib/state';

  const LABELS: Record<Preset, string> = { '1': '24 h', '7': '7 g', '30': '30 g', season: 'Stagione' };
  const dateTime = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  /** The compared period with its year: last year's dates look the same otherwise. */
  const withYear = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  let from = $state('');
  let to = $state('');
  let error = $state<string | null>(null);
  /** On the phone the bar is one line until touched. */
  let open = $state(false);

  // The fields follow the span on screen (a preset slides with the clock).
  $effect(() => {
    from = toLocalInput($periodSpan.from);
    to = toLocalInput($periodSpan.to);
    error = null;
  });

  const summary = $derived(
    'preset' in $periodStore ? LABELS[$periodStore.preset] : `${dateTime.format(new Date($periodSpan.from * 1000))} → ${dateTime.format(new Date($periodSpan.to * 1000))}`,
  );
  const compareShort = $derived(COMPARE_MODES.find((m) => m.id === $compareStore)?.short ?? '');
  const compareRange = $derived(
    $compareSpanStore ? `${withYear.format(new Date($compareSpanStore.from * 1000))} → ${withYear.format(new Date($compareSpanStore.to * 1000))}` : '',
  );

  function choose(preset: Preset): void {
    setPeriod({ preset });
    open = false;
  }

  function apply(event: SubmitEvent): void {
    event.preventDefault();
    const f = fromLocalInput(from);
    const t = fromLocalInput(to);
    if (f === null || t === null) {
      error = 'Data o ora non valida';
      return;
    }
    const chosen = { from: f, to: t };
    error = spanError(chosen);
    if (error) return;
    setPeriod(chosen);
    open = false;
  }
</script>

<!-- The one period of the sections: charts, totals, days and events all follow it. -->
<form id="period" class="period" class:open aria-label="Periodo di grafici, totali, giorni ed eventi" onsubmit={apply}>
  <button type="button" class="toggle" aria-expanded={open} onclick={() => (open = !open)}>
    <span>Periodo: <strong>{summary}</strong>{#if compareShort} · con {compareShort}{/if}</span>
    <span aria-hidden="true">{open ? '▴' : '▾'}</span>
  </button>
  <span class="period-title">Periodo</span>
  <div class="presets" role="group" aria-label="Periodi rapidi">
    {#each PRESETS as preset (preset)}
      <button type="button" aria-pressed={'preset' in $periodStore && $periodStore.preset === preset} onclick={() => choose(preset)}>{LABELS[preset]}</button>
    {/each}
    <button
      type="button"
      class="back"
      disabled={!$canGoBack}
      onclick={goBack}
      aria-label="Periodo precedente"
      title="Torna al periodo precedente (anche con doppio clic su un grafico)">↶</button
    >
  </div>
  <div class="span-fields">
    <label>da <input type="datetime-local" required bind:value={from} /></label>
    <label>a <input type="datetime-local" required bind:value={to} /></label>
    <button type="submit">Applica</button>
  </div>
  <div class="compare" role="group" aria-label="Confronta con">
    <span class="compare-title">Confronta con</span>
    {#each COMPARE_MODES as mode (mode.id)}
      <button type="button" aria-pressed={$compareStore === mode.id} onclick={() => setCompare(mode.id)}>{mode.label}</button>
    {/each}
    {#if compareRange}<span class="compare-range">{compareRange}</span>{/if}
  </div>
  {#if error}
    <p class="period-error" role="alert">{error}</p>
  {/if}
</form>

<style>
  .toggle {
    display: none;
  }

  .compare {
    flex-basis: 100%;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
  }

  .compare-title {
    color: var(--muted);
    font-size: 0.85rem;
    margin-right: 4px;
  }

  .compare-range {
    color: var(--muted);
    font-size: 0.8rem;
    margin-left: 4px;
    font-variant-numeric: tabular-nums;
  }

  @media (max-width: 640px) {
    .toggle {
      display: flex;
      justify-content: space-between;
      width: 100%;
      text-align: left;
    }

    .period-title,
    .period:not(.open) .presets,
    .period:not(.open) .span-fields,
    .period:not(.open) .compare {
      display: none;
    }
  }
</style>
