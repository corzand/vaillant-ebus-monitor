<script lang="ts">
  import Card from '../../components/Card.svelte';
  import { api, fmt } from '../../lib/dom';
  import {
    changedKeys,
    FIELDS,
    fromForm,
    limitOf,
    toForm,
    type Field,
    type RecircAnswer,
    type RecircPreview,
    type RuleKey,
  } from '../../recirc-view';

  /**
   * The recirculation routine: on or off, its rules within their limits, and what new rules would
   * have done over the last 48 hours before they are saved. Every change goes to Eventi.
   */
  const PREVIEW_HOURS = 48;
  const JSON_HEADERS = { 'content-type': 'application/json' };

  let answer = $state<RecircAnswer | null>(null);
  let error = $state<string | null>(null);
  /** In the form's units; undefined while a field is empty. */
  let form = $state<Record<RuleKey, number | null | undefined> | null>(null);
  let preview = $state<{ for: string; answer: RecircPreview } | null>(null);
  let busy = $state(false);
  let notice = $state<string | null>(null);

  async function load(resetForm: boolean): Promise<void> {
    try {
      const next = await api<RecircAnswer>('/api/recirc');
      answer = next;
      if (resetForm || !form) form = toForm(next.settings);
      error = null;
    } catch (err) {
      error = (err as Error).message;
    }
  }

  // The state every 10 s (the pump on, the pipe); the form keeps what is being typed.
  $effect(() => {
    void load(true);
    const timer = setInterval(() => void load(false), 10_000);
    return () => clearInterval(timer);
  });

  const valid = (f: Field, v: number | null | undefined): boolean => {
    if (!answer || v === null || v === undefined || !Number.isFinite(v)) return false;
    const [min, max] = limitOf(f, answer.limits);
    return v >= min && v <= max && (f.key !== 'rises' || Number.isInteger(v));
  };
  const proposed = $derived(form ? fromForm(form) : null);
  const allValid = $derived(Boolean(form && FIELDS.every((f) => valid(f, form![f.key]))));
  const saved = $derived(answer ? fromForm(toForm(answer.settings)) : null);
  const changed = $derived(proposed && saved ? changedKeys(proposed, saved) : []);
  const isDefault = $derived(Boolean(answer && proposed && changedKeys(proposed, fromForm(toForm(answer.defaults))).length === 0));
  const shownPreview = $derived(preview && proposed && preview.for === JSON.stringify(proposed) ? preview.answer : null);
  const s = $derived(answer?.status ?? null);

  async function runPreview(): Promise<void> {
    if (!proposed || !allValid || busy) return;
    busy = true;
    notice = null;
    const key = JSON.stringify(proposed);
    try {
      const result = await api<RecircPreview>(`/api/recirc/simulate?hours=${PREVIEW_HOURS}`, { method: 'POST', headers: JSON_HEADERS, body: key });
      preview = { for: key, answer: result };
    } catch (err) {
      notice = `Anteprima non riuscita: ${(err as Error).message}`;
    } finally {
      busy = false;
    }
  }

  async function send(body: object, done: string): Promise<void> {
    if (busy) return;
    busy = true;
    notice = null;
    try {
      await api('/api/recirc/settings', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
      await load(true);
      notice = done;
    } catch (err) {
      notice = `Non salvato: ${(err as Error).message}`;
    } finally {
      busy = false;
    }
  }

  const toggle = () => answer && void send({ enabled: !answer.settings.enabled }, answer.settings.enabled ? 'Routine spenta.' : 'Routine attivata.');
  const save = (event: SubmitEvent) => {
    event.preventDefault();
    if (proposed && allValid && changed.length > 0) void send(proposed, 'Regole salvate.');
  };

  const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
  const minutes = (m: number) => `${fmt(m, m < 10 ? 1 : 0)} min`;
  /** A limit as it is written: no decimals when it is whole. */
  const num = (v: number) => v.toLocaleString('it-IT', { maximumFractionDigits: 1 });
</script>

<section aria-labelledby="routine-title">
  <h2 id="routine-title">Routine del ricircolo</h2>
  {#if error && !answer}
    <p class="empty-note">Errore: {error}</p>
  {:else if answer && form}
    {#if !answer.available}
      <p class="hint">
        La routine non può comandare la pompa: sul Pi manca <code>RECIRC_CONTROL=on</code>. Puoi comunque provare le regole sulle ultime {PREVIEW_HOURS}
        ore.
      </p>
    {:else}
      <div class="cards">
        <Card
          label="Routine automatica"
          value={answer.settings.enabled ? 'attiva' : 'spenta'}
          sub={answer.settings.enabled ? 'accende la pompa con il movimento in bagno' : 'la pompa non viene comandata'}
          tone={answer.settings.enabled ? 'on' : undefined}
        />
        {#if s}
          <Card
            label="Pompa"
            value={s.running ? `accesa da ${mmss(s.running.sec)}` : 'spenta dalla routine'}
            sub={s.running
              ? s.running.reason === 'no_probe'
                ? 'a tempo: la sonda non risponde'
                : `partita con il tubo a ${fmt(s.running.tempStart, 1)} °C`
              : undefined}
            tone={s.running ? 'on' : undefined}
          />
          <Card
            label="Tubo ai collettori"
            value={s.pipeTemp === null ? '—' : `${fmt(s.pipeTemp, 1)} °C`}
            sub={s.pipeTemp === null
              ? 'sonda muta: si parte a tempo'
              : s.running
                ? 'la pompa si spegne quando sale'
                : s.pipeTemp < answer.settings.startBelow
                  ? 'freddo: col movimento parte'
                  : 'caldo: col movimento non parte'}
            tone={s.pipeTemp === null ? 'warn' : undefined}
          />
        {/if}
      </div>
      {#if s?.stuck}
        <p class="hint warn">La presa non risponde al comando di spegnimento: il Pi riprova ogni 10 secondi. Se serve, spegnila dall’app della presa.</p>
      {/if}
      <div class="actions">
        <button type="button" class:on={!answer.settings.enabled} disabled={busy} onclick={toggle}>
          {answer.settings.enabled ? 'Spegni la routine' : 'Attiva la routine'}
        </button>
      </div>
      {#if !answer.settings.enabled}
        <p class="hint">Prima di attivarla spegni ogni altra automazione che accende la pompa, altrimenti la comandano in due.</p>
      {/if}
    {/if}

    <form class="rules" onsubmit={save}>
      {#each FIELDS as f (f.key)}
        {@const [min, max] = limitOf(f, answer.limits)}
        {@const ok = valid(f, form[f.key])}
        <label class="rule">
          <span class="name">{f.label}</span>
          <span class="value">
            <input type="number" inputmode="decimal" {min} {max} step={f.step} bind:value={form[f.key]} aria-invalid={!ok} />
            {#if f.unit}<span class="unit">{f.unit}</span>{/if}
          </span>
          <span class="hint">{f.hint} Da {num(min)} a {num(max)}{f.unit ? ` ${f.unit}` : ''}.</span>
        </label>
      {/each}
      <div class="actions">
        <button type="button" disabled={busy || !allValid} onclick={runPreview}>Anteprima sulle ultime {PREVIEW_HOURS} ore</button>
        <button type="submit" class="on" disabled={busy || !allValid || changed.length === 0 || !answer.available}>Salva le regole</button>
        <button type="button" disabled={busy || isDefault} onclick={() => answer && (form = toForm(answer.defaults))}>Valori iniziali</button>
        {#if changed.length > 0}
          <button type="button" disabled={busy} onclick={() => answer && (form = toForm(answer.settings))}>Annulla le modifiche</button>
        {/if}
      </div>
    </form>
    {#if notice}
      <p class="hint">{notice}</p>
    {/if}

    {#if shownPreview}
      {@const p = shownPreview}
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>{p.hours} ore</th><th>Avvii</th><th>Accesa</th><th>Tubo caldo</th></tr>
          </thead>
          <tbody>
            <tr><td>Davvero</td><td>{p.current.real.runs}</td><td>{minutes(p.current.real.minutes)}</td><td>—</td></tr>
            <tr><td>Regole salvate</td><td>{p.current.runs}</td><td>{minutes(p.current.minutes)}</td><td>{p.current.skipped}</td></tr>
            <tr class="new"><td>Queste regole</td><td>{p.proposed.runs}</td><td>{minutes(p.proposed.minutes)}</td><td>{p.proposed.skipped}</td></tr>
          </tbody>
        </table>
      </div>
      <p class="hint">
        “Tubo caldo”: movimenti in bagno con il tubo già caldo, per cui la pompa non parte.{p.proposed.motions === 'real runs'
          ? ' I movimenti del sensore non sono ancora registrati: al loro posto valgono le partenze vere della pompa.'
          : ''}
      </p>
    {/if}
  {:else}
    <p class="empty-note">Caricamento…</p>
  {/if}
</section>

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

  .warn {
    color: var(--warn);
    font-weight: 600;
  }

  .rules {
    margin-top: 14px;
    display: grid;
    gap: 10px;
    grid-template-columns: repeat(auto-fill, minmax(16em, 1fr));
  }

  .rules .actions {
    grid-column: 1 / -1;
  }

  .rule {
    display: grid;
    gap: 4px;
    align-content: start;
  }

  .name {
    font-size: 0.9rem;
  }

  .value {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .value input {
    width: 6em;
    font: inherit;
    font-variant-numeric: tabular-nums;
    padding: 5px 8px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--text);
  }

  .value input[aria-invalid='true'] {
    border-color: var(--bad);
    outline-color: var(--bad);
  }

  .unit {
    color: var(--muted);
    font-size: 0.85rem;
  }

  .new td {
    font-weight: 600;
  }
</style>
