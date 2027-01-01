<script lang="ts">
  import Alarm from './home/Alarm.svelte';
  import Lights from './home/Lights.svelte';
  import Shutters from './home/Shutters.svelte';
</script>

<!-- "Casa": what in the home can be switched or moved, and the alarm. Each part asks its own box, so one that is silent does not hide the other. -->
<Lights />
<Shutters />
<Alarm />
