<script lang="ts">
  import { onDestroy } from 'svelte';
  import { destroyCharts } from '../lib/charts';
  import { periodSpan } from '../lib/state';
  import { DHW_CHARTS, loadDhwView } from './dhw-view';

  $effect(() => {
    void loadDhwView($periodSpan);
  });
  onDestroy(() => destroyCharts(DHW_CHARTS));
</script>

<p id="dhw-missing" class="empty-note" hidden>Presa dell'acqua calda non configurata.</p>

<section id="dhw-section" aria-labelledby="dhw-title" hidden>
  <h2 id="dhw-title">Acqua calda (aroSTOR)</h2>
  <div id="dhw-totals" class="cards totals"></div>
  <p id="dhw-note" class="hint"></p>
  <h3 id="dhw-chart-title">Potenza assorbita (W)</h3>
  <div id="chart-dhw" class="chart"></div>
  <p id="dhw-chart-note" class="hint" hidden>Le fasce colorate indicano quando gira la pompa di ricircolo.</p>
</section>
