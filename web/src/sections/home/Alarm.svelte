<script lang="ts">
  import { api, nowSec } from '../../lib/dom';
  import {
    affected,
    describeArea,
    describeFailure,
    describeInputs,
    describeOutcome,
    describeReading,
    leftOut,
    needsForce,
    obstacles,
    question,
    type AlarmAnswer,
    type AreasAction,
    type AreasOutcome,
  } from '../../alarm-view';

  /**
   * The home's alarm. The panel takes one session at a time and the phone's app needs it too: the page connects
   * when a person presses, and by asking every couple of seconds says that somebody is still looking. Areas are
   * set and unset, and the gate's button pressed, only while it is live and after a confirmation.
   */
  const POLL_MS = 2_000;
  const JSON_HEADERS = { 'content-type': 'application/json' };

  let answer = $state<AlarmAnswer | null>(null);
  let error = $state<string | null>(null);
  let now = $state(nowSec());

  let chosen = $state<number[]>([]);
  /** The command that waits for its confirmation. `force` is settled here, never while a finger is on its way to the button. */
  let asking = $state<{ action: AreasAction; force: boolean } | null>(null);
  let sending = $state(false);
  let notice = $state<{ text: string; good: boolean } | null>(null);

  /** The gate's button: waiting for its confirmation, or its answer. */
  let gate = $state<'asking' | 'sending' | null>(null);
  let gateNotice = $state<{ text: string; good: boolean } | null>(null);

  const open = $derived(answer?.available && !answer.locked ? answer : null);
  const connected = $derived(open !== null && open.connection !== 'off');

  async function ask(path: string, init?: RequestInit): Promise<void> {
    try {
      answer = await api<AlarmAnswer>(path, init);
      error = null;
    } catch (err) {
      error = (err as Error).message;
    }
    now = nowSec();
  }
  const look = () => void (document.hidden && answer ? undefined : ask('/api/alarm'));
  const connect = () => void ask('/api/alarm/connect', { method: 'POST', headers: JSON_HEADERS, body: '{}' });

  function propose(action: AreasAction): void {
    notice = null;
    asking = { action, force: action === 'set' && needsForce(affected('set', open?.panel?.areas ?? [], chosen)) };
  }

  async function command(action: AreasAction, areas: number[], force: boolean): Promise<void> {
    sending = true;
    notice = null;
    let outcome: AreasOutcome = 'unconfirmed';
    try {
      const next = await api<AlarmAnswer & { outcome: AreasOutcome }>('/api/alarm/areas', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ action, areas, force }) });
      ({ outcome } = next);
      answer = next;
      now = nowSec();
      notice = { text: describeOutcome(outcome, action), good: outcome === 'done' || outcome === 'already' };
    } catch (err) {
      // The server's own refusals are plain errors; anything else is an answer that was lost on the way.
      const lost = err instanceof TypeError || err instanceof SyntaxError;
      notice = { text: lost ? describeOutcome('unconfirmed', action) : (err as Error).message, good: false };
    }
    sending = false;
    if (notice.good) chosen = [];
    // Something opened meanwhile: the list and "anyway" come up, and a person decides.
    asking = action === 'set' && (outcome === 'notReady' || outcome === 'refused') && needsForce(affected('set', open?.panel?.areas ?? [], areas)) ? { action, force: true } : null;
  }

  async function pressGate(output: number): Promise<void> {
    gate = 'sending';
    gateNotice = null;
    try {
      answer = await api<AlarmAnswer>('/api/alarm/gate', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ output }) });
      now = nowSec();
      gateNotice = { text: 'Comando inviato: la centrale non dice se si muove, controlla il cancello', good: true };
    } catch (err) {
      const lost = err instanceof TypeError || err instanceof SyntaxError;
      gateNotice = { text: lost ? 'Nessuna risposta, ma il comando può essere partito: controlla il cancello prima di riprovare' : (err as Error).message, good: false };
    }
    gate = null;
  }

  // A question left open must not come back with the connection, minutes later.
  $effect(() => {
    if (open?.connection === 'live') return;
    asking = null;
    if (gate === 'asking') gate = null;
  });
  $effect(() => {
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  });
  $effect(() => {
    if (!connected) return;
    const timer = setInterval(look, POLL_MS);
    return () => clearInterval(timer);
  });
</script>

{#if answer?.available || (error && !answer)}
  <section aria-labelledby="alarm-title">
    <h2 id="alarm-title">Allarme</h2>
    {#if error}
      <p class="warn" role="status">{error}.</p>
    {/if}
    {#if answer?.available && answer.locked}
      <p class="hint">L'allarme si vede solo con il login: apri la dashboard dal suo indirizzo esterno, anche da casa.</p>
    {/if}
    {#if open}
      {@const panel = open.panel}
      <div class="head">
        <span class="sub" role="status">{describeReading(open.connection, open.readTs, now)}</span>
        <button type="button" disabled={connected} onclick={connect}>{open.connection === 'off' ? 'Leggi adesso' : open.connection === 'live' ? 'Collegata' : 'Collegamento…'}</button>
      </div>
      {#if open.failure && open.connection !== 'live'}
        <p class="warn" role="status">{describeFailure(open.failure)}.</p>
      {/if}
      {#if panel}
        {@const inputs = describeInputs(panel.inputs)}
        {@const omitted = leftOut(panel.inputs)}
        {@const commands = open.areasControl && open.connection === 'live' && !panel.levels}
        <ul class:old={open.connection !== 'live'}>
          {#each panel.areas as area (area.id)}
            <li>
              <label>
                {#if commands && (area.canSet || area.canUnset)}
                  <input type="checkbox" value={area.id} bind:group={chosen} disabled={sending || asking !== null} />
                {/if}
                <span>
                  {area.name}
                  {#each area.faults as fault, i (i)}
                    <span class="sub">{fault}</span>
                  {/each}
                </span>
              </label>
              <strong class:alarm={area.state === 'alarm'}>{describeArea(area.state)}</strong>
            </li>
          {/each}
        </ul>
        {#if commands}
          <div class="commands">
            {#if asking}
              {@const { action, force } = asking}
              {@const areas = affected(action, panel.areas, chosen)}
              {@const left = force ? obstacles(areas, panel.inputs) : []}
              <div role="group" aria-labelledby="alarm-question">
                <p id="alarm-question"><strong>{areas.length > 0 ? question(action, areas) : 'Non c’è più niente da cambiare.'}</strong></p>
                {#if force}
                  <p class="warn">{left.length > 0 ? `Inserendo comunque, la centrale lascia fuori dall'allarme: ${left.join(' · ')}.` : 'Ora è tutto chiuso.'}</p>
                {/if}
                <div class="buttons">
                  <button type="button" class="go" disabled={sending || areas.length === 0} onclick={() => void command(action, areas.map((a) => a.id), force)}>{sending ? 'Aspetto la centrale…' : action === 'unset' ? 'Disinserisci' : force ? 'Inserisci comunque' : 'Inserisci'}</button>
                  <button type="button" disabled={sending} onclick={() => (asking = null)}>Annulla</button>
                </div>
              </div>
            {:else}
              <div class="buttons">
                <button type="button" disabled={affected('set', panel.areas, chosen).length === 0} onclick={() => propose('set')}>Inserisci…</button>
                <button type="button" disabled={affected('unset', panel.areas, chosen).length === 0} onclick={() => propose('unset')}>Disinserisci…</button>
              </div>
              {#if chosen.length === 0}
                <p class="hint">Scegli una o più aree.</p>
              {/if}
            {/if}
          </div>
        {/if}
        {#if notice}
          <p class={notice.good ? 'notice' : 'warn'} role="status">{notice.text}.</p>
        {/if}
        <ul class:old={open.connection !== 'live'}>
          <li>
            <div>
              <div>{inputs.text}</div>
              {#if inputs.names.length > 0}
                <div class="sub">{inputs.names.join(' · ')}</div>
              {/if}
            </div>
          </li>
          {#if omitted.length > 0}
            <li>
              <div>
                <div class="omitted">{omitted.length === 1 ? "Un sensore escluso: non fa scattare l'allarme" : `${omitted.length} sensori esclusi: non fanno scattare l'allarme`}</div>
                <div class="sub">{omitted.join(' · ')}</div>
              </div>
            </li>
          {/if}
          {#each panel.faults as fault, i (i)}
            <li><div>Guasto della centrale: {fault}</div></li>
          {/each}
          {#each panel.outputs as output (output.id)}
            <li>
              <div>
                <div>{output.name}</div>
                <div class="sub">Uscita della centrale</div>
              </div>
              {#if open.gateOutput === output.id && open.connection === 'live'}
                {#if gate === null}
                  <button type="button" class="press" onclick={() => ((gate = 'asking'), (gateNotice = null))}>Aziona…</button>
                {:else}
                  <div class="confirm" role="group" aria-labelledby="gate-question">
                    <p id="gate-question"><strong>Azionare {output.name}?</strong></p>
                    <p class="sub">Vale come il pulsante del telecomando: se si sta muovendo può fermarsi, se è aperto può chiudersi.</p>
                    <div class="buttons">
                      <button type="button" class="go" disabled={gate === 'sending'} onclick={() => void pressGate(output.id)}>{gate === 'sending' ? 'Invio…' : 'Aziona'}</button>
                      <button type="button" disabled={gate === 'sending'} onclick={() => (gate = null)}>Annulla</button>
                    </div>
                  </div>
                {/if}
              {/if}
              {#if gateNotice && open.gateOutput === output.id}
                <p class={gateNotice.good ? 'notice' : 'warn'} role="status">{gateNotice.text}.</p>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
      {#if !open.areasControl}
        <p class="hint">Comandi spenti: si attivano con PYRONIX_AREAS_CONTROL=on.</p>
      {/if}
      <p class="hint">Finché è collegata, l'app Pyronix sul telefono non può entrare. Si scollega da sola quando lasci la pagina, e al più dopo 5 minuti. Per gli avvisi di allarme vale l'app Pyronix.</p>
    {/if}
  </section>
{/if}

<style>
  .head,
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
  }

  .head {
    margin-bottom: 10px;
  }

  .head button {
    min-height: 40px;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  li {
    padding: 10px 0;
    border-top: 1px solid var(--border);
    overflow-wrap: anywhere;
  }

  label {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: 1 1 10em;
  }

  input {
    flex: none;
    width: 22px;
    height: 22px;
    margin: 0;
    accent-color: var(--accent);
  }

  label .sub {
    display: block;
  }

  .commands {
    padding: 10px 0 14px;
    border-top: 1px solid var(--border);
  }

  .confirm,
  li > p {
    flex-basis: 100%;
  }

  .commands p,
  .confirm p {
    margin: 0 0 10px;
  }

  .press {
    min-height: 44px;
  }

  .commands .hint {
    margin: 8px 0 0;
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .buttons button {
    flex: 1 1 8em;
    min-height: 44px;
  }

  .go {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  .notice {
    margin: 0 0 10px;
    font-size: 0.9rem;
  }

  /* Not live: what it was, not what it is. */
  .old {
    opacity: 0.65;
  }

  .sub {
    color: var(--muted);
    font-size: 0.85rem;
  }

  .alarm,
  .omitted,
  .warn {
    color: var(--warn);
  }

  .warn {
    margin: 0 0 10px;
    font-size: 0.9rem;
    font-weight: 600;
  }
</style>
