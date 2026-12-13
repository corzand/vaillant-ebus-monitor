<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Comparison } from '../compare';

  /** A figure with its label and a line of detail; a link when it leads somewhere. */
  let {
    label,
    value,
    sub = undefined,
    tone = undefined,
    href = undefined,
    compare = undefined,
    children = undefined,
  }: {
    label: string;
    value: string;
    sub?: string | undefined;
    tone?: 'warn' | 'on' | 'electric' | 'thermal' | undefined;
    href?: string | undefined;
    /** The same figure in the period compared with; unset: no comparison. */
    compare?: Comparison | null | undefined;
    children?: Snippet;
  } = $props();
</script>

{#if href}
  <a class="card link {tone ?? ''}" {href}>
    <div class="label">{label} <span aria-hidden="true">›</span></div>
    <div class="value">{value}</div>
    {#if sub}<div class="sub">{sub}</div>{/if}
    {#if compare}<div class="cmp {compare.tone}">{compare.text}{#if compare.tone === 'better'}<span class="sr-only"> (meglio)</span>{:else if compare.tone === 'worse'}<span class="sr-only"> (peggio)</span>{/if}</div>{/if}
    {@render children?.()}
  </a>
{:else}
  <div class="card {tone ?? ''}">
    <div class="label">{label}</div>
    <div class="value">{value}</div>
    {#if sub}<div class="sub">{sub}</div>{/if}
    {#if compare}<div class="cmp {compare.tone}">{compare.text}{#if compare.tone === 'better'}<span class="sr-only"> (meglio)</span>{:else if compare.tone === 'worse'}<span class="sr-only"> (peggio)</span>{/if}</div>{/if}
    {@render children?.()}
  </div>
{/if}

<style>
  .link {
    color: inherit;
    text-decoration: none;
  }

  .cmp {
    margin-top: 2px;
    color: var(--muted);
    font-size: 0.8rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .cmp.better {
    color: var(--ok);
  }

  .cmp.worse {
    color: var(--bad);
  }

  .link:hover {
    border-color: var(--accent);
  }
</style>
