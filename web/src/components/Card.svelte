<script lang="ts">
  import type { Snippet } from 'svelte';

  /** A figure with its label and a line of detail; a link when it leads somewhere. */
  let {
    label,
    value,
    sub = undefined,
    tone = undefined,
    href = undefined,
    children = undefined,
  }: { label: string; value: string; sub?: string | undefined; tone?: 'warn' | 'on' | 'electric' | 'thermal' | undefined; href?: string | undefined; children?: Snippet } = $props();
</script>

{#if href}
  <a class="card link {tone ?? ''}" {href}>
    <div class="label">{label} <span aria-hidden="true">›</span></div>
    <div class="value">{value}</div>
    {#if sub}<div class="sub">{sub}</div>{/if}
    {@render children?.()}
  </a>
{:else}
  <div class="card {tone ?? ''}">
    <div class="label">{label}</div>
    <div class="value">{value}</div>
    {#if sub}<div class="sub">{sub}</div>{/if}
    {@render children?.()}
  </div>
{/if}

<style>
  .link {
    color: inherit;
    text-decoration: none;
  }

  .link:hover {
    border-color: var(--accent);
  }
</style>
