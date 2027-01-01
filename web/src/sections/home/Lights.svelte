<script lang="ts">
  import { api } from '../../lib/dom';
  import { applyCommand, describeRoom, level, lit, shining, slideTo, splitScenes, targetOf, type Light, type LightCommand, type LightsAnswer, type Room } from '../../lights-view';

  /** The home's lights, room by room. The page shows a command at once and asks the bridge again right after. */
  const POLL_MS = 5_000;
  /** The bridge needs a moment before it gives the new state of a whole room. */
  const SETTLE_MS = 1_200;
  const JSON_HEADERS = { 'content-type': 'application/json' };

  let answer = $state<LightsAnswer | null>(null);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  /** The slider under the finger, and where it is. */
  let sliding = $state<{ key: string; value: number } | null>(null);
  let waiting: LightCommand[] = [];
  let sending = false;
  /** Counts the commands: a reading that started before the last one is dropped. */
  let changes = 0;
  let settle: ReturnType<typeof setTimeout> | undefined;

  async function load(): Promise<void> {
    // Out of sight the page asks nothing more, once it has something to show.
    if (sending || sliding || (document.hidden && answer)) return;
    const before = changes;
    try {
      const next = await api<LightsAnswer>('/api/lights');
      if (before !== changes || sliding) return;
      answer = next;
      error = null;
    } catch (err) {
      error = (err as Error).message;
    }
  }

  $effect(() => {
    const look = () => void load();
    look();
    const timer = setInterval(look, POLL_MS);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      clearTimeout(settle);
      document.removeEventListener('visibilitychange', look);
    };
  });

  function send(command: LightCommand): void {
    if (!answer) return;
    changes++;
    notice = null;
    answer = { ...answer, rooms: applyCommand(answer.rooms, command) };
    waiting = [...waiting.filter((c) => targetOf(c) !== targetOf(command)), command];
    void drain();
  }

  /** One command at a time, in order. */
  async function drain(): Promise<void> {
    if (sending) return;
    sending = true;
    clearTimeout(settle);
    for (let command = waiting.shift(); command; command = waiting.shift()) {
      try {
        const { result } = await api<{ result: string }>('/api/lights', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(command) });
        if (result === 'partly') notice = 'Comando inviato, ma almeno una luce non ha risposto.';
      } catch (err) {
        notice = `Non riuscito: ${(err as Error).message}`;
      }
    }
    sending = false;
    changes++;
    settle = setTimeout(() => void load(), SETTLE_MS);
  }

  function slid(target: { light: string } | { room: string }, value: number): void {
    sliding = null;
    send(slideTo(target, value));
  }
</script>

{#snippet controls(target: { light: string } | { room: string }, name: string, lights: Light[])}
  {@const key = JSON.stringify(target)}
  {@const on = lights.some(shining)}
  {@const held = sliding?.key === key ? sliding.value : null}
  {@const at = held ?? level(lights)}
  {@const bright = held !== null || lit(lights)}
  {@const off = !answer?.control || lights.every((l) => !l.reachable)}
  {#if at !== null}
    <div class="level">
      <input
        type="range"
        class:idle={!bright}
        min="1"
        max="100"
        value={at}
        disabled={off}
        aria-label={`Luminosità, ${name}`}
        aria-valuetext={bright ? `${at} %` : `spenta, ${at} %`}
        oninput={(e) => (sliding = { key, value: Number(e.currentTarget.value) })}
        onchange={(e) => slid(target, Number(e.currentTarget.value))}
      />
      <span class="percent" aria-hidden="true">{bright ? `${at} %` : ''}</span>
    </div>
  {/if}
  <button type="button" class="switch" role="switch" aria-checked={on} aria-label={name} disabled={off} onclick={() => send({ ...target, on: !on })}><span></span></button>
{/snippet}

{#snippet scenes(list: Room['scenes'])}
  <div class="scenes">
    {#each list as scene (scene.id)}
      <button type="button" aria-pressed={scene.active} disabled={!answer?.control} onclick={() => send({ scene: scene.id })}>{scene.name}</button>
    {/each}
  </div>
{/snippet}

{#if error}
  <p class="message warn" role="status">{error}. {answer ? 'Lo stato qui sotto è l\'ultimo letto.' : ''}</p>
{/if}
{#if notice}
  <p class="message" role="status">{notice}</p>
{/if}

{#if answer && !answer.available}
  <section>
    <h2>Luci</h2>
    <p class="hint">Nessun Bridge Hue configurato (HUE_BRIDGE).</p>
  </section>
{:else if answer}
  {#if !answer.control}
    <p class="message">Comandi spenti: si attivano con HUE_LIGHTS_CONTROL=on.</p>
  {/if}
  {#each answer.rooms as room (room.id)}
    {@const { first, others } = splitScenes(room.scenes)}
    <section aria-labelledby={`room-${room.id}`}>
      <div class="row">
        <div class="name">
          <h2 id={`room-${room.id}`}>{room.name}</h2>
          <div class="sub">{describeRoom(room)}</div>
        </div>
        {#if room.group}
          {@render controls({ room: room.id }, `luci di ${room.name}`, room.lights)}
        {/if}
      </div>
      {#if first.length > 0}
        {@render scenes(first)}
      {/if}
      {#if others.length > 0}
        <details>
          <summary>Altre scene ({others.length})</summary>
          {@render scenes(others)}
        </details>
      {/if}
      {#if room.lights.length > 1 || !room.group}
        <ul>
          {#each room.lights as light (light.id)}
            <li class="row">
              <div class="name">
                {light.name}
                {#if !light.reachable}<div class="sub">Senza corrente</div>{/if}
              </div>
              {@render controls({ light: light.id }, light.name, [light])}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {:else}
    <p class="message">Il Bridge Hue non ha luci.</p>
  {/each}
{/if}

<style>
  .message {
    margin: 16px 0 0;
    font-size: 0.9rem;
  }

  .warn {
    color: var(--warn);
    font-weight: 600;
  }

  /* Name, slider and switch on one line; on the phone the slider goes under, as wide as the finger needs. */
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 20em) auto;
    grid-template-areas: 'name level switch';
    align-items: center;
    gap: 4px 16px;
  }

  .name {
    grid-area: name;
    overflow-wrap: anywhere;
  }

  h2 {
    margin: 0;
  }

  .sub {
    color: var(--muted);
    font-size: 0.85rem;
  }

  .level {
    grid-area: level;
    display: flex;
    align-items: center;
    gap: 10px;
  }

  input[type='range'] {
    flex: 1;
    min-width: 0;
    height: 32px;
    margin: 0;
    accent-color: var(--accent);
    /* A vertical scroll that starts on the slider still scrolls the page. */
    touch-action: pan-y;
  }

  /* Off: where it will come back on. */
  input.idle {
    accent-color: var(--muted);
  }

  .percent {
    width: 3.2em;
    text-align: right;
    color: var(--muted);
    font-size: 0.85rem;
    font-variant-numeric: tabular-nums;
  }

  .switch {
    grid-area: switch;
    width: 52px;
    height: 32px;
    padding: 3px;
    border-radius: 16px;
    background: var(--border);
    border-color: var(--border);
  }

  .switch span {
    display: block;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--surface);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.3);
    transition: transform 0.15s;
  }

  .switch[aria-checked='true'] {
    background: var(--accent);
    border-color: var(--accent);
  }

  .switch[aria-checked='true'] span {
    transform: translateX(20px);
  }

  .scenes {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 12px;
  }

  details {
    margin-top: 10px;
  }

  summary {
    color: var(--muted);
    font-size: 0.85rem;
    cursor: pointer;
    padding: 4px 0;
  }

  ul {
    list-style: none;
    margin: 14px 0 0;
    padding: 0;
  }

  li {
    padding: 8px 0;
    border-top: 1px solid var(--border);
  }

  @media (max-width: 640px) {
    .row {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas:
        'name switch'
        'level level';
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .switch span {
      transition: none;
    }
  }
</style>
