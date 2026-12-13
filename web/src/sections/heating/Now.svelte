<script lang="ts">
  import { onMount } from 'svelte';
  import { refreshNow } from '../overview';

  /**
   * Riscaldamento's "Adesso", above the period bar: the heat pump right now does not depend on the
   * period. Drawn by sections/overview.ts with the current settings (the App refreshes both every 30 s).
   */
  onMount(() => void refreshNow());
</script>

<section aria-labelledby="now-title">
  <h2 id="now-title">Adesso</h2>
  <div id="now-cards" class="cards totals"></div>
</section>
