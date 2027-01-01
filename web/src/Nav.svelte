<script lang="ts">
  import { ROUTES, type Route, type RouteInfo } from './routes';

  let { current }: { current: RouteInfo } = $props();

  /** Line icons (Feather, MIT), drawn with the text colour. */
  const ICONS: Record<Route, string> = {
    overview: 'M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 22V12h6v10',
    home: 'M9 18h6M10 22h4M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14',
    energy: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z',
    heating: 'M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z',
    dhw: 'M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z',
    events: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  };
</script>

<!-- Tabs under the title on a wide screen, a bar at the bottom on the phone (within reach of the thumb). -->
<nav aria-label="Sezioni">
  {#each ROUTES as r (r.id)}
    <a href={r.hash} aria-current={r.id === current.id ? 'page' : undefined}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[r.id]} /></svg>
      <span class="long">{r.label}</span>
      <span class="short">{r.short}</span>
    </a>
  {/each}
</nav>

<style>
  nav {
    max-width: 960px;
    margin: 12px auto 0;
    padding: 0 16px;
    display: flex;
    gap: 4px;
    border-bottom: 1px solid var(--border);
  }

  a {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 12px;
    color: var(--muted);
    text-decoration: none;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
    font-weight: 550;
  }

  a:hover {
    color: var(--text);
  }

  a[aria-current='page'] {
    color: var(--text);
    border-bottom-color: var(--accent);
  }

  svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .short {
    display: none;
  }

  @media (max-width: 640px) {
    nav {
      position: fixed;
      inset: auto 0 0 0;
      z-index: 30;
      margin: 0;
      padding: 0;
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 0;
      background: var(--surface);
      border-top: 1px solid var(--border);
      border-bottom: 0;
    }

    a {
      flex-direction: column;
      gap: 1px;
      padding: 6px 2px 4px;
      margin: 0;
      border-bottom: 0;
      border-top: 2px solid transparent;
      font-size: 0.66rem;
      font-weight: 600;
      text-align: center;
    }

    a[aria-current='page'] {
      color: var(--accent);
      border-top-color: var(--accent);
    }

    svg {
      width: 20px;
      height: 20px;
    }

    .long {
      display: none;
    }

    .short {
      display: block;
    }

    /* Room for the bar under the last section. */
    :global(body) {
      padding-bottom: 56px;
    }
  }
</style>
