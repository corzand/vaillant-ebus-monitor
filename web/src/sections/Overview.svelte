<script lang="ts">
  import { onMount } from 'svelte';
  import { refreshNow, refreshToday } from './overview';

  // "Adesso" every 30 s comes with the status line (App); "Oggi" every minute while on screen.
  onMount(() => {
    void refreshNow();
    void refreshToday();
    const timer = setInterval(() => void refreshToday(), 60_000);
    return () => clearInterval(timer);
  });
</script>

<section aria-labelledby="today-title">
  <h2 id="today-title">Oggi</h2>
  <div id="today" class="cards today"></div>
  <p id="today-note" class="hint"></p>
</section>

<section aria-labelledby="now-title">
  <h2 id="now-title">Adesso</h2>
  <div id="now-cards" class="cards"></div>
</section>
