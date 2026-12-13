<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { destroyCharts } from '../lib/charts';
  import { periodSpan } from '../lib/state';
  import { HEATING_CHARTS, loadHeating } from './heating';
  import { refreshNow } from './overview';

  $effect(() => {
    void loadHeating($periodSpan);
  });
  // "Adesso" and the current parameters (the App refreshes them every 30 s).
  onMount(() => void refreshNow());
  onDestroy(() => destroyCharts(HEATING_CHARTS));
</script>

<section aria-labelledby="now-title">
  <h2 id="now-title">Adesso</h2>
  <div id="now-cards" class="cards totals"></div>
</section>

<section aria-labelledby="totals-title">
  <h2 id="totals-title">Totali del periodo</h2>
  <div id="totals" class="cards totals"></div>
  <p id="totals-note" class="hint"></p>
</section>

<section aria-labelledby="charts-title">
  <h2 id="charts-title">Grafici</h2>
  <p class="hint">
    Trascina su un grafico per ingrandire un intervallo: diventa il periodo di tutte le sezioni. Doppio clic per tornare al periodo precedente. Le linee
    tratteggiate verticali indicano i cambi di parametro.
  </p>
  <h3>Temperature (°C)</h3>
  <div id="chart-temp" class="chart"></div>
  <h3>Potenze (kW)</h3>
  <div id="chart-power" class="chart"></div>
  <h3>Modulazione compressore (%)</h3>
  <div id="chart-mod" class="chart"></div>
</section>

<section aria-labelledby="params-title">
  <h2 id="params-title">Impostazioni attuali</h2>
  <dl id="params" class="params"></dl>
</section>

<section aria-labelledby="days-title">
  <h2 id="days-title">Giorni</h2>
  <div id="days" class="table-wrap"></div>
</section>
