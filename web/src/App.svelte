<script lang="ts">
  import { onMount } from 'svelte';
  import { fly } from 'svelte/transition';
  import Nav from './Nav.svelte';
  import PeriodBar from './PeriodBar.svelte';
  import Dhw from './sections/Dhw.svelte';
  import Energy from './sections/Energy.svelte';
  import Events from './sections/Events.svelte';
  import Home from './sections/Home.svelte';
  import Heating from './sections/Heating.svelte';
  import HeatingNow from './sections/heating/Now.svelte';
  import Overview from './sections/Overview.svelte';
  import { setCatalog } from './lib/catalog';
  import { api, el } from './lib/dom';
  import { lastMove, route } from './lib/router';
  import { period, pointerDown, reload } from './lib/state';
  import type { Catalog } from './lib/types';
  import { enableSwipe } from './lib/swipe';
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
    const noSwipe = enableSwipe(document.body);
    return () => {
      timers.forEach(clearInterval);
      noSwipe();
    };
  });

  /** A new section slides in from the side it comes from in the bar (not with reduced motion). */
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const slide = (node: Element) => fly(node, { x: lastMove * 40, duration: lastMove === 0 || still.matches ? 0 : 180 });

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
    {#key $route.id}
      <div in:slide>
        <!-- Riscaldamento shows the heat pump right now first: it does not depend on the period. -->
        {#if $route.id === 'heating'}
          <HeatingNow />
        {/if}
        {#if $route.period}
          <PeriodBar />
        {/if}
        {#if $route.id === 'energy'}
          <Energy />
        {:else if $route.id === 'home'}
          <Home />
        {:else if $route.id === 'heating'}
          <Heating />
        {:else if $route.id === 'dhw'}
          <Dhw />
        {:else if $route.id === 'events'}
          <Events />
        {:else}
          <Overview />
        {/if}
      </div>
    {/key}
  {/if}
</main>
