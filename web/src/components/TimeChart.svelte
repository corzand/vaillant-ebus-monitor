<script lang="ts">
  import { onDestroy } from 'svelte';
  import type uPlot from 'uplot';
  import type { Span } from '../period';
  import { destroyCharts, drawChart, type Line } from '../lib/charts';
  import type { Series, StoredEvent } from '../lib/types';

  /** A uPlot time chart (src/lib/charts.ts): drag to zoom the page's period, double click to go back. */
  let {
    id,
    lines,
    series,
    span,
    changes = [],
    yRange = undefined,
    plugins = [],
  }: { id: string; lines: Line[]; series: Series; span: Span; changes?: StoredEvent[]; yRange?: [number, number] | undefined; plugins?: uPlot.Plugin[] } = $props();

  $effect(() => {
    drawChart(id, lines, series, changes, span, yRange, plugins);
  });
  onDestroy(() => destroyCharts([id]));
</script>

<div {id} class="chart"></div>
