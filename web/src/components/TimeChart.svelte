<script lang="ts">
  import { onDestroy } from 'svelte';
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
  }: { id: string; lines: Line[]; series: Series; span: Span; changes?: StoredEvent[]; yRange?: [number, number] | undefined } = $props();

  $effect(() => {
    drawChart(id, lines, series, changes, span, yRange);
  });
  onDestroy(() => destroyCharts([id]));
</script>

<div {id} class="chart"></div>
