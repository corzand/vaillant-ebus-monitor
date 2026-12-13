<script lang="ts">
  import { contextOf, type EventContext } from '../events-view';
  import { dateTime, nowSec } from '../lib/dom';
  import { setPeriod } from '../lib/state';
  import type { StoredEvent } from '../lib/types';
  import { describe } from '../sections/events';

  /** Events, newest first; one with a context opens it when touched (its section, on its period). */
  let { events }: { events: StoredEvent[] } = $props();

  function open(c: EventContext): void {
    setPeriod({ from: c.from, to: c.to });
    if (location.hash !== c.hash) location.hash = c.hash;
  }
</script>

<ul class="events">
  {#each events as e (e.id)}
    {@const context = contextOf(e, nowSec())}
    <li class="kind-{e.kind}">
      <time datetime={new Date(e.ts * 1000).toISOString()}>{dateTime.format(new Date(e.ts * 1000))}</time>
      {#if context}
        <button type="button" class="open" onclick={() => open(context)}>{describe(e)} <span class="arrow" aria-hidden="true">›</span></button>
      {:else}
        <span>{describe(e)}</span>
      {/if}
    </li>
  {/each}
</ul>

<style>
  .open {
    font: inherit;
    color: inherit;
    background: none;
    border: 0;
    padding: 0;
    margin: 0;
    text-align: left;
    cursor: pointer;
    overflow-wrap: anywhere;
  }

  .open:hover,
  .open:focus-visible {
    text-decoration: underline;
  }

  .arrow {
    color: var(--accent);
    font-weight: 600;
  }
</style>
