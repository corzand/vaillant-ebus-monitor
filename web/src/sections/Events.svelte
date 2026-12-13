<script lang="ts">
  import { onMount } from 'svelte';
  import { periodSpan } from '../lib/state';
  import { loadEvents, setupNoteForm } from './events';

  $effect(() => {
    void loadEvents($periodSpan);
  });
  onMount(() => setupNoteForm());
</script>

<section aria-labelledby="events-title">
  <h2 id="events-title">Eventi</h2>
  <form id="note-form" class="note-form">
    <label for="note-text" class="sr-only">Nota</label>
    <input id="note-text" name="text" maxlength="1000" placeholder="Aggiungi una nota, es. finestre aperte 2 ore" autocomplete="off" />
    <button type="submit">Salva</button>
  </form>
  <ul id="events" class="events"></ul>
</section>
