<script lang="ts">
  import { api, nowSec } from '../../lib/dom';
  import { describeArea, describeFailure, describeInputs, describeReading, leftOut, type AlarmAnswer } from '../../alarm-view';

  /**
   * The home's alarm, read only. The panel takes one session at a time and the phone's app needs it too: the page
   * connects when a person presses, and by asking every couple of seconds says that somebody is still looking.
   */
  const POLL_MS = 2_000;
  const JSON_HEADERS = { 'content-type': 'application/json' };

  let answer = $state<AlarmAnswer | null>(null);
  let error = $state<string | null>(null);
  let now = $state(nowSec());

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
        <ul class:old={open.connection !== 'live'}>
          {#each panel.areas as area (area.id)}
            <li>
              <div>
                <div>{area.name}</div>
                {#each area.faults as fault, i (i)}
                  <div class="sub">{fault}</div>
                {/each}
              </div>
              <strong class:alarm={area.state === 'alarm'}>{describeArea(area.state)}</strong>
            </li>
          {/each}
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
            </li>
          {/each}
        </ul>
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
