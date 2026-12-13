<script lang="ts">
  import { onDestroy } from 'svelte';
  import { destroyCharts } from '../lib/charts';
  import { periodSpan } from '../lib/state';
  import { ENERGY_CHARTS, loadEnergy } from './energy';

  $effect(() => {
    void loadEnergy($periodSpan);
  });
  onDestroy(() => destroyCharts(ENERGY_CHARTS));
</script>

<p id="solar-missing" class="empty-note" hidden>Fotovoltaico non configurato: questa sezione usa i dati SolarEdge.</p>

<section id="solar-section" aria-labelledby="solar-title" hidden>
  <h2 id="solar-title">Casa e fotovoltaico</h2>
  <div id="solar-totals" class="cards totals"></div>
  <p id="solar-note" class="hint"></p>
  <h3 id="solar-chart-title">Consumi e produzione (kW)</h3>
  <div id="chart-solar" class="chart"></div>
  <p class="hint">
    <span id="solar-parts"
      >Ogni barra è il consumo di tutta la casa, diviso in riscaldamento (aroTHERM), acqua calda (aroSTOR) e resto (auto elettriche, elettrodomestici,
      luci).</span
    > La linea è la produzione del fotovoltaico. Barre per quarto d'ora fino a 2 giorni, per ora fino a 10, per giorno fino a 3 mesi, per mese oltre; le batterie, in media sulla barra.
  </p>
  <h3>Batterie, stato di carica (%)</h3>
  <div id="chart-battery" class="chart"></div>
</section>

<section id="cost-section" aria-labelledby="cost-title" hidden>
  <h2 id="cost-title">Spesa elettrica</h2>
  <div id="cost-cards" class="cards totals"></div>
  <h3>Voci come in bolletta</h3>
  <div id="cost-bill" class="table-wrap"></div>
  <p id="cost-note" class="hint"></p>
</section>
