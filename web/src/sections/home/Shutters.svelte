<script lang="ts">
  import { api, nowSec } from '../../lib/dom';
  import { describeLast, MOVES, type LastMove, type Move, type Shutter, type ShuttersAnswer } from '../../shutters-view';

  /** The RTS shutters. They never say where they are: the page shows the app's last command, not a state. */
  const POLL_MS = 60_000;
  const JSON_HEADERS = { 'content-type': 'application/json' };

  let answer = $state<ShuttersAnswer | null>(null);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let now = $state(nowSec());
  /** Counts the commands: a reading that started before the last one is dropped. */
  let changes = 0;

  async function load(): Promise<void> {
    if (document.hidden && answer) return;
    const before = changes;
    try {
      const next = await api<ShuttersAnswer>('/api/shutters');
      if (before !== changes) return;
      answer = next;
      error = null;
    } catch (err) {
      error = (err as Error).message;
    }
    now = nowSec();
  }

  $effect(() => {
    const look = () => void load();
    look();
    const timer = setInterval(look, POLL_MS);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  });

  /** No button waits for another command: "Ferma" must work at once. */
  async function send(shutter: Shutter, move: Move): Promise<void> {
    changes++;
    notice = null;
    try {
      const { last } = await api<{ last: LastMove }>('/api/shutters', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ shutter: shutter.id, move }) });
      shutter.last = last;
      error = null;
    } catch (err) {
      notice = `Non riuscito, ${shutter.name}: ${(err as Error).message}`;
    }
    changes++;
    now = nowSec();
  }
</script>

{#if answer?.available || (error && !answer)}
  <section aria-labelledby="shutters-title">
    <h2 id="shutters-title">Persiane</h2>
    {#if error}
      <p class="warn" role="status">{error}.</p>
    {/if}
    {#if notice}
      <p class="warn" role="status">{notice}.</p>
    {/if}
    {#if answer}
      {#if !answer.control}
        <p class="hint">Comandi spenti: si attivano con TAHOMA_SHUTTERS_CONTROL=on.</p>
      {/if}
      <ul>
        {#each answer.shutters as shutter (shutter.id)}
          <li>
            <div>
              <div class="name">{shutter.name}</div>
              <div class="sub">{describeLast(shutter.last, now)}</div>
            </div>
            <div class="moves" role="group" aria-label={shutter.name}>
              {#each MOVES as m (m.move)}
                <button type="button" disabled={!answer.control} onclick={() => void send(shutter, m.move)}>{m.label}</button>
              {/each}
            </div>
          </li>
        {:else}
          <li>Il TaHoma non ha persiane RTS.</li>
        {/each}
      </ul>
      <p class="hint">Le persiane non dicono dove sono: qui c'è solo l'ultimo comando di quest'app, non quelli del telecomando. “Ferma” è il tasto “my” del telecomando: premuto su una persiana già ferma, può portarla alla posizione preferita.</p>
    {/if}
  </section>
{/if}

<style>
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 10px 0;
    border-top: 1px solid var(--border);
  }

  li:first-child {
    border-top: 0;
    padding-top: 0;
  }

  .name {
    overflow-wrap: anywhere;
  }

  /* The box's names often start in lower case. */
  .name::first-letter {
    text-transform: uppercase;
  }

  .sub {
    color: var(--muted);
    font-size: 0.85rem;
  }

  .moves {
    display: grid;
    grid-template-columns: repeat(3, minmax(4.8em, 1fr));
    gap: 8px;
  }

  .moves button {
    min-height: 40px;
  }

  .warn {
    margin: 0 0 10px;
    color: var(--warn);
    font-size: 0.9rem;
    font-weight: 600;
  }

  @media (max-width: 640px) {
    .moves {
      width: 100%;
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }

    .moves button {
      padding: 6px 4px;
    }
  }
</style>
