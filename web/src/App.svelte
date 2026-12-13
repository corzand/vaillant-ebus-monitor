<script lang="ts">
  import { onMount } from 'svelte';
  import Nav from './Nav.svelte';
  import PeriodBar from './PeriodBar.svelte';
  import Dhw from './sections/Dhw.svelte';
  import Energy from './sections/Energy.svelte';
  import Events from './sections/Events.svelte';
  import Heating from './sections/Heating.svelte';
  import Overview from './sections/Overview.svelte';
  import { setCatalog } from './lib/catalog';
  import { api, el } from './lib/dom';
  import { route } from './lib/router';
  import { period, pointerDown, reload } from './lib/state';
  import type { Catalog } from './lib/types';
  import { refreshNow } from './sections/overview';

  let ready = $state(false);

  onMount(() => {
    void (async () => {
      try {
        setCatalog(await api<Catalog>('/api/catalog'));
      } catch (err) {
        document.getElementById('status')?.replaceChildren(el('span', `Impossibile contattare l'app: ${(err as Error).message}`, 'bad'));
        return;
      }
      ready = true;
      void refreshNow();
    })();
    const timers = [
      // The status line under the title (and "Adesso" where it is on screen).
      setInterval(() => void refreshNow(), 30_000),
      // A preset slides with the clock; a period typed in or dragged stays put. No refresh under a
      // drag or while the dates are being edited (it would overwrite them).
      setInterval(() => {
        if ('preset' in period && !pointerDown && !document.getElementById('period')?.contains(document.activeElement)) reload();
      }, 5 * 60_000),
    ];
    return () => timers.forEach(clearInterval);
  });

  // Each section starts at the top.
  $effect(() => {
    void $route.id;
    window.scrollTo(0, 0);
  });
</script>

<header>
  <h1>Pompa di calore</h1>
  <p id="status" class="status">Caricamento…</p>
</header>

<Nav current={$route} />

<main>
  {#if ready}
    {#if $route.period}
      <PeriodBar />
    {/if}
    {#key $route.id}
      {#if $route.id === 'energy'}
        <Energy />
      {:else if $route.id === 'heating'}
        <Heating />
      {:else if $route.id === 'dhw'}
        <Dhw />
      {:else if $route.id === 'events'}
        <Events />
      {:else}
        <Overview />
      {/if}
    {/key}
  {/if}
</main>
