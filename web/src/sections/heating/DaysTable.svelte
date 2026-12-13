<script lang="ts">
  import { OLD_SETUP, type HeatingDay } from '../../heating-view';
  import { dayName, duration, fmt, withUnit } from '../../lib/dom';

  /** One row per calendar day of the period, with the old setup as reference. */
  let { days }: { days: HeatingDay[] } = $props();

  const share = (d: HeatingDay) => (d.kwh && d.compressorKwh !== null ? ` (${fmt((d.compressorKwh / d.kwh) * 100, 0)}%)` : '');
</script>

{#if days.length === 0}
  <p class="empty-note">Nessun giorno completo nel periodo: i dati di un giorno arrivano con il report delle 8:00 del giorno dopo.</p>
{/if}
<div class="table-wrap">
  <table>
    <thead>
      <tr>
        <th>Giorno</th><th>T est.</th><th>Gradi-giorno</th><th>kWh el. (contatore)</th><th>kWh el./GG</th><th>Solo compressore</th><th>Cicli</th><th>Durata media</th><th>Più corto</th>
      </tr>
    </thead>
    <tbody>
      {#each [...days].reverse() as d (d.date)}
        <tr>
          <td>{dayName.format(new Date(`${d.date}T12:00:00`))}</td>
          <td>{withUnit(d.meanOutdoor, '°C')}</td>
          <td>{fmt(d.degreeDays)}</td>
          <td>{d.kwh === null ? '—' : `${fmt(d.kwh, 0)} ±1${d.powerCut ? ' (impianto spento per una parte del giorno)' : ''}`}</td>
          <td>{fmt(d.kwhPerDegreeDay, 2)}</td>
          <td>{fmt(d.compressorKwh)}{share(d)}</td>
          <td>{d.cycles.count}</td>
          <td>{duration(d.cycles.avgSec)}</td>
          <td>{duration(d.cycles.minSec)}</td>
        </tr>
      {/each}
      <tr class="reference">
        <td>Vecchio assetto (1–8 nov, media)</td>
        <td>{withUnit(OLD_SETUP.meanOutdoor, '°C')}</td>
        <td>{fmt(OLD_SETUP.degreeDaysPerDay)}</td>
        <td>{fmt(OLD_SETUP.kwhPerDay)}</td>
        <td>{fmt(OLD_SETUP.kwhPerDegreeDay, 2)}</td>
        <td>—</td><td>—</td><td>—</td><td>—</td>
      </tr>
    </tbody>
  </table>
</div>
<p class="empty-note">
  kWh elettrici dal contatore della centralina (lo stesso del display e del vecchio assetto), risoluzione 1 kWh. "Solo compressore" è la somma della potenza istantanea: non conta
  standby e consumi sotto 0,1 kW. Cicli: finestra 08–08 che termina il giorno dopo.
</p>
