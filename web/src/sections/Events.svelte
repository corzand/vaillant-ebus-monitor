<script lang="ts">
  import EventList from '../components/EventList.svelte';
  import { EVENT_KINDS, filterCounts, FILTERS, inFilter, type EventFilter } from '../events-view';
  import { api } from '../lib/dom';
  import { periodSpan } from '../lib/state';
  import type { StoredEvent } from '../lib/types';

  /** Eventi: the history of the period by kind, with notes; each event opens its context. */
  let events = $state<StoredEvent[] | null>(null);
  let error = $state<string | null>(null);
  let filter = $state<EventFilter>('all');
  let text = $state('');
  let saving = $state(false);
  let notice = $state<string | null>(null);
  /** Bumped after a note is saved: the list loads again. */
  let saved = $state(0);

  $effect(() => {
    const span = $periodSpan;
    void saved;
    let stale = false;
    error = null;
    api<StoredEvent[]>(`/api/events?from=${span.from}&to=${span.to}&kinds=${EVENT_KINDS.join(',')}`).then(
      (v) => !stale && (events = v),
      (err: Error) => !stale && (error = err.message),
    );
    return () => {
      stale = true;
    };
  });

  const counts = $derived(events ? filterCounts(events.map((e) => e.kind)) : null);
  const visible = $derived((events ?? []).filter((e) => inFilter(e.kind, filter)));

  async function save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const note = text.trim();
    if (!note || saving) return;
    saving = true;
    try {
      const at = await api<{ id: number; ts: number }>('/api/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: note }) });
      text = '';
      // A note is written now: with a period in the past it is saved but not in the list.
      notice = at.ts < $periodSpan.from || at.ts >= $periodSpan.to ? 'Nota salvata: è fuori dal periodo mostrato.' : null;
      saved++;
    } catch (err) {
      notice = `Nota non salvata: ${(err as Error).message}`;
    } finally {
      saving = false;
    }
  }
</script>

<section aria-labelledby="events-title">
  <h2 id="events-title">Eventi</h2>
  <form class="note-form" onsubmit={save}>
    <label for="note-text" class="sr-only">Nota</label>
    <input id="note-text" bind:value={text} maxlength="1000" placeholder="Aggiungi una nota, es. finestre aperte 2 ore" autocomplete="off" />
    <button type="submit" disabled={saving || text.trim() === ''}>Salva</button>
  </form>
  {#if notice}
    <p class="hint">{notice}</p>
  {/if}

  <div class="filters" role="group" aria-label="Tipo di evento">
    {#each FILTERS as f (f.id)}
      <button type="button" aria-pressed={filter === f.id} onclick={() => (filter = f.id)}>{f.label}{counts ? ` ${counts[f.id]}` : ''}</button>
    {/each}
  </div>

  {#if error}
    <p class="empty-note">Errore: {error}</p>
  {:else if events}
    {#if visible.length === 0}
      <p class="empty-note">{filter === 'all' ? 'Nessun evento nel periodo.' : 'Nessun evento di questo tipo nel periodo.'}</p>
    {:else}
      <EventList events={visible} />
      <p class="hint">Tocca un evento con › per vederlo nel suo contesto: la sezione giusta, sul periodo attorno.</p>
    {/if}
  {/if}
</section>

<style>
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 4px 0 12px;
  }
</style>
