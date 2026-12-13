<script lang="ts">
  import { cycleSpan } from '../../heating-view';
  import { dateTime, duration, fmt } from '../../lib/dom';
  import { setPeriod } from '../../lib/state';
  import type { CyclesAnswer } from '../../lib/types';

  /** The compressor cycles of the period, newest first; touching one opens the charts on it. */
  let { data }: { data: CyclesAnswer } = $props();

  /** The first ones only until asked: a week has some sixty cycles. */
  const FIRST = 10;
  let all = $state(false);
  const short = (sec: number) => sec < data.shortSec;
  const shown = $derived(all ? data.cycles : data.cycles.slice(0, FIRST));
  const shortCount = $derived(data.cycles.filter((c) => short(c.durationSec)).length);
</script>

{#if data.total === 0}
  <p class="hint">Nessun ciclo concluso nel periodo.</p>
{:else}
  <p class="hint">
    {data.total === data.cycles.length ? `${data.total} ${data.total === 1 ? 'ciclo' : 'cicli'}` : `I ${data.cycles.length} più recenti di ${data.total} cicli`}{shortCount > 0
      ? `, ${shortCount} sotto i ${fmt(data.shortSec / 60, 0)} minuti (segnati con ⚠)`
      : ''}. Tocca un ciclo per vederlo nei grafici.
  </p>
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>Inizio</th><th>Durata</th><th>kWh</th><th>Mandata</th><th>Esterna</th></tr>
      </thead>
      <tbody>
        {#each shown as c (c.start)}
          <tr class:short={short(c.durationSec)}>
            <td>
              <button type="button" class="open" onclick={() => setPeriod(cycleSpan(c.start, c.end))}>
                {dateTime.format(new Date(c.start * 1000))}
              </button>
            </td>
            <td>{short(c.durationSec) ? '⚠ ' : ''}{duration(c.durationSec)}</td>
            <td>{fmt(c.kwh, 2)}</td>
            <td>{c.meanFlow === null ? '—' : `${fmt(c.meanFlow)} °C`}</td>
            <td>{c.meanOutdoor === null ? '—' : `${fmt(c.meanOutdoor)} °C`}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  {#if !all && data.cycles.length > FIRST}
    <button type="button" class="more" onclick={() => (all = true)}>Mostra tutti ({data.cycles.length})</button>
  {/if}
{/if}

<style>
  .open {
    font: inherit;
    color: var(--accent);
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
    text-align: left;
  }

  .more {
    margin-top: 8px;
    font: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--accent);
    background: none;
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 12px;
    cursor: pointer;
  }

  .short td {
    color: var(--warn);
    font-weight: 600;
  }

  .short .open {
    color: var(--warn);
  }
</style>
