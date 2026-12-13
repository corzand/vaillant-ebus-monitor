<script lang="ts">
  import { barName, finer, niceMax, niceTicks, type Bucket, type Part } from '../energy-view';

  export interface Bar {
    ts: number;
    /** One value per part, in the parts' order (bottom first). */
    values: number[];
    /** The line drawn over the bars (photovoltaic production); null: none for this bar. */
    line: number | null;
  }

  /**
   * Stacked bars of the parts of the house, drawn in SVG: a bar is touched to see its figures, and
   * from there its span becomes the period ("open"). Works the same with a mouse and on a phone.
   */
  let {
    bars,
    parts,
    bucket,
    unit,
    digits = 1,
    lineLabel = undefined,
    lineUnit = undefined,
    lineColor = '--pv',
    label = 'Consumi della casa, divisi per parte',
    axisLabel = undefined,
    height = 220,
    still = false,
    compare = undefined,
    onopen = () => {},
  }: {
    bars: Bar[];
    parts: Part[];
    bucket: Bucket;
    unit: string;
    digits?: number;
    lineLabel?: string | undefined;
    /** The line has its own scale, on the right, in this unit; unset: the bars' scale. */
    lineUnit?: string | undefined;
    lineColor?: string;
    /** What the chart shows, for screen readers. */
    label?: string;
    /** What the left axis measures, written above it ("kW, media per quarto d'ora"). */
    axisLabel?: string | undefined;
    height?: number;
    /** A picture only: bars are not touched one by one (the chart as a whole is a link). */
    still?: boolean;
    /** For each bar, the total of the bar at the same position in the period compared with (null: no data); drawn hollow beside it. */
    compare?: (number | null)[] | undefined;
    onopen?: (ts: number) => void;
  } = $props();

  const HEIGHT = $derived(height);
  const M = $derived({ top: 8, right: lineUnit ? 36 : 8, bottom: 22, left: 44 });

  let width = $state(600);
  let selected = $state<number | null>(null);

  const number = (v: number, d = digits) => v.toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d });
  const totals = $derived(bars.map((b) => b.values.reduce((a, v) => a + v, 0)));
  const lineValues = $derived(bars.map((b) => b.line ?? 0));
  const top = $derived(niceMax(Math.max(0, ...totals, ...(lineUnit ? [] : lineValues), ...(compare ?? []).map((v) => v ?? 0))));
  const lineTop = $derived(lineUnit ? niceMax(Math.max(0, ...lineValues)) : top);
  const plotW = $derived(Math.max(10, width - M.left - M.right));
  const plotH = $derived(HEIGHT - M.top - M.bottom);
  const step = $derived(bars.length > 0 ? plotW / bars.length : plotW);
  const gap = $derived(Math.min(2, step * 0.15));
  /** With a comparison each slot holds two bars: this period's, then the other one's, hollow. */
  const barW = $derived(Math.max(1, compare ? (step - gap) / 2 : step - gap));
  const y = (v: number) => M.top + plotH - (v / top) * plotH;
  const yLine = (v: number) => M.top + plotH - (v / lineTop) * plotH;
  const scale = $derived(niceTicks(top));
  const ticks = $derived(scale.ticks);
  const labelEvery = $derived(Math.max(1, Math.ceil(52 / step)));

  const tick = (ts: number): string => {
    const d = new Date(ts * 1000);
    if (bucket === 'month') return d.toLocaleString('it-IT', { month: 'short' });
    if (bucket === 'day') return `${d.getDate()}/${d.getMonth() + 1}`;
    return d.toLocaleString('it-IT', { hour: '2-digit', minute: '2-digit' });
  };

  const linePath = $derived(
    bars
      .map((b, i) => (b.line === null ? null : `${M.left + i * step + step / 2},${yLine(b.line)}`))
      .reduce((path: string, p, i, all) => (p === null ? path : `${path}${path === '' || all[i - 1] === null ? 'M' : 'L'}${p}`), ''),
  );

  const selectedBar = $derived(selected === null ? null : (bars[selected] ?? null));

  // A new set of bars: nothing selected.
  $effect(() => {
    void bars;
    selected = null;
  });

  function choose(i: number): void {
    selected = selected === i ? null : i;
  }
</script>

{#snippet stack(bar: Bar, x: number)}
  <rect class="hit" {x} y={M.top} width={Math.max(1, step - gap)} height={plotH} />
  {#each parts as part, p (part.id)}
    {@const below = bar.values.slice(0, p).reduce((a, v) => a + v, 0)}
    {@const value = bar.values[p] ?? 0}
    {#if value > 0}
      <rect {x} y={y(below + value)} width={barW} height={Math.max(0, y(below) - y(below + value))} style="fill: var({part.color})" />
    {/if}
  {/each}
{/snippet}

<div class="wrap" bind:clientWidth={width}>
  {#if axisLabel && bars.length > 0}
    <p class="axis-label">{axisLabel}</p>
  {/if}
  {#if bars.length === 0}
    <p class="empty">Nessun dato nel periodo</p>
  {:else}
    <svg {width} height={HEIGHT} role="img" aria-label="{label}, per {bucket === 'month' ? 'mese' : bucket === 'day' ? 'giorno' : 'ora'}">
      {#each ticks as t (t)}
        <line class="grid" x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} />
        <text class="axis" x={M.left - 6} y={y(t)} text-anchor="end" dominant-baseline="middle">{number(t, scale.digits)}</text>
      {/each}
      {#if lineUnit}
        {#each [0, 0.5, 1] as f (f)}
          <text class="axis" x={M.left + plotW + 6} y={yLine(f * lineTop)} dominant-baseline="middle" style="fill: var({lineColor})">{number(f * lineTop, lineTop <= 10 ? 1 : 0)}</text>
        {/each}
      {/if}
      {#each bars as bar, i (bar.ts)}
        {@const x = M.left + i * step + gap / 2}
        {#if still}
          <g class="bar still">{@render stack(bar, x)}</g>
        {:else}
          <g
            class="bar"
            class:selected={selected === i}
            class:dim={selected !== null && selected !== i}
            role="button"
            tabindex="0"
            aria-label="{barName(bar.ts, bucket)}: {number(totals[i] ?? 0)} {unit}"
            onclick={() => choose(i)}
            onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), choose(i))}
          >
            {@render stack(bar, x)}
          </g>
        {/if}
        {@const other = compare?.[i] ?? null}
        {#if other !== null && other > 0}
          <rect class="other" x={x + barW} y={y(other)} width={Math.max(1, barW - 1)} height={Math.max(0, y(0) - y(other))} />
        {/if}
        {#if i % labelEvery === 0}
          <text class="axis" x={M.left + i * step + step / 2} y={HEIGHT - 6} text-anchor="middle">{tick(bar.ts)}</text>
        {/if}
      {/each}
      {#if linePath}
        <path class="line" d={linePath} style="stroke: var({lineColor})" />
      {/if}
    </svg>
  {/if}

  <ul class="legend">
    {#each parts as part (part.id)}
      <li><span class="swatch" style="background: var({part.color})"></span>{part.label}</li>
    {/each}
    {#if compare}
      <li><span class="swatch other-swatch"></span>Periodo di confronto</li>
    {/if}
    {#if lineLabel}
      <li><span class="swatch line-swatch" style="background: var({lineColor})"></span>{lineLabel}{lineUnit ? ` (${lineUnit}, scala a destra)` : ''}</li>
    {/if}
  </ul>

  {#if selectedBar && selected !== null}
    {@const bar = selectedBar}
    <div class="detail" role="status">
      <strong>{barName(bar.ts, bucket)}</strong>: {number(totals[selected] ?? 0)} {unit}
      <ul>
        {#each parts as part, p (part.id)}
          {#if (bar.values[p] ?? 0) > 0}
            <li><span class="swatch" style="background: var({part.color})"></span>{part.label}: {number(bar.values[p] ?? 0)} {unit}</li>
          {/if}
        {/each}
        {#if compare}
          {@const other = compare[selected] ?? null}
          <li><span class="swatch other-swatch"></span>Periodo di confronto: {other === null ? 'nessun dato' : `${number(other)} ${unit}`}</li>
        {/if}
        {#if lineLabel && bar.line !== null}
          <li><span class="swatch line-swatch" style="background: var({lineColor})"></span>{lineLabel}: {number(bar.line)} {lineUnit ?? unit}</li>
        {/if}
      </ul>
      {#if finer[bucket]}
        <button type="button" onclick={() => onopen(bar.ts)}>Apri {barName(bar.ts, bucket)} ›</button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .wrap {
    width: 100%;
  }

  .axis-label {
    margin: 0 0 2px;
    color: var(--muted);
    font-size: 0.75rem;
  }

  svg {
    display: block;
    overflow: visible;
  }

  .grid {
    stroke: var(--border);
  }

  .axis {
    fill: var(--muted);
    font-size: 11px;
  }

  .bar {
    cursor: pointer;
    outline: none;
  }

  .bar .hit {
    fill: transparent;
  }

  .bar.still {
    cursor: inherit;
  }

  .bar:not(.still):hover .hit,
  .bar:focus-visible .hit,
  .bar.selected .hit {
    fill: color-mix(in srgb, var(--accent) 12%, transparent);
  }

  .bar.dim rect:not(.hit) {
    opacity: 0.45;
  }

  .line {
    fill: none;
    stroke: var(--pv);
    stroke-width: 2;
  }

  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    list-style: none;
    margin: 8px 0 0;
    padding: 0;
    font-size: 0.8rem;
    color: var(--muted);
  }

  .swatch {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 2px;
    margin-right: 5px;
    vertical-align: -1px;
  }

  .other {
    fill: none;
    stroke: var(--muted);
    stroke-width: 1;
    pointer-events: none;
  }

  .other-swatch {
    background: none;
    border: 1px solid var(--muted);
  }

  .line-swatch {
    height: 3px;
    vertical-align: 2px;
    background: var(--pv);
  }

  .detail {
    margin-top: 10px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 10px;
    font-size: 0.9rem;
  }

  .detail ul {
    list-style: none;
    margin: 6px 0 8px;
    padding: 0;
    color: var(--muted);
  }

  .empty {
    color: var(--muted);
    padding: 24px 0;
    text-align: center;
  }
</style>
