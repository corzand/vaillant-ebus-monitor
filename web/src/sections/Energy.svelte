<script lang="ts">
  import { energyView } from '../energy-view';
  import { hash } from '../lib/router';
  import Charging from './energy/Charging.svelte';
  import EnergyMain from './energy/EnergyMain.svelte';
  import Offers from './energy/Offers.svelte';

  const view = $derived(energyView($hash));
</script>

{#if view.view === 'charging'}
  <Charging car={view.car} />
{:else if view.view === 'offers'}
  <Offers />
{:else}
  <EnergyMain />
{/if}
