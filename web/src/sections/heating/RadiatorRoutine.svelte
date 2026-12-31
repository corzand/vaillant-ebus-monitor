<script lang="ts">
  import Card from '../../components/Card.svelte';
  import { api, at, dateTime, nowSec } from '../../lib/dom';
  import type { StoredEvent } from '../../lib/types';
  import { DAYS, describeRun, FIELDS, fromForm, routineState, sameSettings, toForm, windowsOf, type DayKey, type RoutineAnswer, type RoutineForm } from '../../radiator-routine-view';

  /** The electric radiator's routine: on or off, "heat now", its last runs, its hours and temperature. Every change goes to Eventi. */
  const BOOST_MIN = 30;
  const RUNS_SEC = 48 * 3600;
  const RUNS_SHOWN = 6;
  const JSON_HEADERS = { 'content-type': 'application/json' };

  let answer = $state<RoutineAnswer | null>(null);
  let form = $state<RoutineForm | null>(null);
  let runs = $state<StoredEvent[]>([]);
  let busy = $state(false);
  let notice = $state<string | null>(null);

  async function load(resetForm: boolean): Promise<void> {
    try {
      const next = await api<RoutineAnswer>('/api/radiator/routine');
      answer = next;
      if (resetForm || !form) form = toForm(next.settings);
      if (next.available) runs = (await api<StoredEvent[]>(`/api/events?kinds=radiator_auto&from=${nowSec() - RUNS_SEC}&to=${nowSec() + 60}`)).slice(0, RUNS_SHOWN);
    } catch (err) {
      if (!answer) notice = `Errore: ${(err as Error).message}`;
    }
  }

  // The state every 10 s; the form keeps what is being typed.
  $effect(() => {
    void load(true);
    const timer = setInterval(() => void load(false), 10_000);
    return () => clearInterval(timer);
  });

  const proposed = $derived(form && answer ? fromForm(form, answer.limits) : null);
  const changed = $derived(Boolean(form && answer && (!proposed || !sameSettings(proposed, answer.settings))));
  const doing = $derived(answer?.status ? routineState(answer.status, answer.settings, nowSec(), at) : null);

  const numberOk = (key: (typeof FIELDS)[number]): boolean => {
    const v = form?.numbers[key.key];
    if (!answer || v === null || v === undefined || !Number.isFinite(v)) return false;
    const [min, max] = answer.limits[key.key];
    return v * key.scale >= min && v * key.scale <= max;
  };

  async function send(path: string, body: object, done: string, resetForm: boolean): Promise<void> {
    if (busy) return;
    busy = true;
    notice = null;
    try {
      await api(`/api/radiator/routine/${path}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
      await load(resetForm);
      notice = done;
    } catch (err) {
      notice = `Non riuscito: ${(err as Error).message}`;
    } finally {
      busy = false;
    }
  }

  const toggle = () => answer && void send('settings', { enabled: !answer.settings.enabled }, answer.settings.enabled ? 'Routine spenta.' : 'Routine attivata.', false);
  const boost = (minutes: number) => void send('boost', { minutes }, minutes > 0 ? 'Fatto: scalda se il bagno è sotto la temperatura.' : 'Fermato.', false);
  const save = (event: SubmitEvent) => {
    event.preventDefault();
    if (proposed && changed) void send('settings', proposed, 'Regole salvate.', true);
  };
  const add = (day: DayKey) => form?.[day].push({ from: '', to: '', ahead: false });
  const remove = (day: DayKey, i: number) => form?.[day].splice(i, 1);
  const num = (v: number) => v.toLocaleString('it-IT', { maximumFractionDigits: 1 });
</script>

{#if answer?.available && form && doing}
  <section aria-labelledby="radiator-routine-title">
    <h2 id="radiator-routine-title">Routine del termosifone</h2>
    <div class="cards">
      <Card label="Routine automatica" value={doing.value} sub={doing.sub} tone={doing.tone} />
    </div>
    {#if answer.status?.failing}
      <p class="hint warn">Lo Shelly non risponde ai comandi: il Pi continua a provare. Se era acceso, si spegne da solo entro 15 minuti.</p>
    {/if}
    <div class="actions">
      <button type="button" class:on={!answer.settings.enabled} disabled={busy} onclick={toggle}>{answer.settings.enabled ? 'Spegni la routine' : 'Attiva la routine'}</button>
      {#if answer.settings.enabled}
        {#if answer.status?.boostUntil}
          <button type="button" disabled={busy} onclick={() => boost(0)}>Ferma “scalda adesso”</button>
        {:else}
          <button type="button" class="on" disabled={busy} onclick={() => boost(BOOST_MIN)}>Scalda adesso per {BOOST_MIN} minuti</button>
        {/if}
      {/if}
    </div>
    <p class="hint">Tieni il termostato del radiatore 2–3 °C sopra la temperatura scelta qui, altrimenti si ferma prima lui.</p>

    {#if runs.length > 0}
      <h3>Ultime accensioni</h3>
      <ul class="runs">
        {#each runs as run (run.id)}
          <li><span class="unit">{dateTime.format(new Date(run.ts * 1000))}</span> {describeRun(run)}</li>
        {/each}
      </ul>
    {/if}

    <form class="rules" onsubmit={save}>
      {#each DAYS as day (day.key)}
        {@const rows = form[day.key]}
        <fieldset class="day">
          <legend class="name">{day.label}</legend>
          {#each rows as row, i (row)}
            <div class="value">
              <label class="unit">dalle <input type="time" bind:value={row.from} /></label>
              <label class="unit">alle <input type="time" bind:value={row.to} /></label>
              <label class="unit check"><input type="checkbox" bind:checked={row.ahead} /> scalda in anticipo</label>
              <button type="button" onclick={() => remove(day.key, i)} aria-label={`Togli la fascia ${i + 1}, ${day.label}`}>Togli</button>
            </div>
          {:else}
            <p class="hint">Nessuna fascia: non scalda mai.</p>
          {/each}
          {#if rows.length < answer.maxWindows}
            <div><button type="button" onclick={() => add(day.key)}>Aggiungi una fascia</button></div>
          {/if}
          {#if windowsOf(rows) === null}
            <p class="hint warn">Ogni fascia ha un inizio e una fine più tardi, e le fasce non si sovrappongono.</p>
          {/if}
        </fieldset>
      {/each}
      <p class="hint wide">“Scalda in anticipo”: il bagno è già caldo quando vi alzate. Senza, la fascia parte solo dopo che qualcuno è passato in bagno.</p>
      {#each FIELDS as f (f.key)}
        {@const [min, max] = answer.limits[f.key]}
        <label class="rule">
          <span class="name">{f.label}</span>
          <span class="value">
            <input type="number" inputmode="decimal" min={min / f.scale} max={max / f.scale} step={f.step} bind:value={form.numbers[f.key]} aria-invalid={!numberOk(f)} />
            <span class="unit">{f.unit}</span>
          </span>
          <span class="hint">{f.hint} Da {num(min / f.scale)} a {num(max / f.scale)} {f.unit}.</span>
        </label>
      {/each}
      <div class="actions wide">
        <button type="submit" class="on" disabled={busy || !proposed || !changed}>Salva le regole</button>
        {#if changed}
          <button type="button" disabled={busy} onclick={() => answer && (form = toForm(answer.settings))}>Annulla le modifiche</button>
        {/if}
      </div>
    </form>
    {#if notice}
      <p class="hint" role="status">{notice}</p>
    {/if}
  </section>
{/if}

<style>
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 10px 0 4px;
  }

  button.on {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .runs {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 4px;
    font-size: 0.9rem;
  }

  .warn {
    color: var(--warn);
    font-weight: 600;
  }

  .rules {
    margin-top: 14px;
    display: grid;
    gap: 12px;
    grid-template-columns: repeat(auto-fill, minmax(16em, 1fr));
  }

  .wide,
  .day {
    grid-column: 1 / -1;
  }

  .day {
    display: grid;
    gap: 8px;
    border: 0;
    padding: 0;
    margin: 0;
  }

  .rule {
    display: grid;
    gap: 4px;
    align-content: start;
  }

  .name {
    font-size: 0.9rem;
  }

  .day .name {
    font-weight: 600;
    margin-bottom: 6px;
  }

  .value {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
  }

  .value input[type='number'],
  .value input[type='time'] {
    font: inherit;
    font-variant-numeric: tabular-nums;
    padding: 5px 8px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--text);
  }

  .value input[type='number'] {
    width: 6em;
  }

  .value input[aria-invalid='true'] {
    border-color: var(--bad);
    outline-color: var(--bad);
  }

  .check {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .unit {
    color: var(--muted);
    font-size: 0.85rem;
  }
</style>
