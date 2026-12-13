<script lang="ts">
  import { onMount } from 'svelte';
  import { euro } from '../../cost';
  import { api, fmt } from '../../lib/dom';

  /** The latest weekly scan of the Portale Offerte (src/offers/scan.ts), as kept by the server. */
  interface Offer {
    name: string;
    site: string;
    url: string;
    bands: string;
    durationMonths: number;
    channels: string[];
    payments: string[];
    limiting: string[];
    withdrawalCharges: string | null;
    cost: { total: number; discounts: number; discountNames: string[]; eurPerKwh: { F1: number; F2: number; F3: number }; fixedPerYear: number };
    diff: number;
    pct: number;
  }
  interface Scan {
    at: number;
    result: {
      day: string;
      kwh: { F1: number; F2: number; F3: number };
      powerKw: number;
      current: { total: number; eurPerKwh: { F1: number; F2: number; F3: number }; fixedPerYear: number };
      counts: { domestic: number; fixed: number; compared: number };
      best: Offer[];
    };
  }

  let scan = $state<Scan | null | undefined>(undefined);
  let error = $state<string | null>(null);
  onMount(() => {
    api<{ scan: Scan | null }>('/api/offers')
      .then((a) => (scan = a.scan))
      .catch((err: Error) => (error = err.message));
  });

  const CHANNELS: Record<string, string> = { '01': 'solo web', '02': 'qualsiasi canale', '03': 'punto vendita', '04': 'telefono', '05': 'agenzia', '99': 'altro' };
  const price = (p: { F1: number; F2: number; F3: number }, bands: string) =>
    bands === '01' || (p.F1 === p.F2 && p.F2 === p.F3)
      ? `${fmt(p.F1, 4)} €/kWh`
      : bands === '91'
        ? `F1 ${fmt(p.F1, 4)}, F23 ${fmt(p.F2, 4)} €/kWh`
        : `F1 ${fmt(p.F1, 4)}, F2 ${fmt(p.F2, 4)}, F3 ${fmt(p.F3, 4)} €/kWh`;
  const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${euro(Math.abs(v), 0)}`;
  const pct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v * 100), 1)}%`;
  const when = new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
</script>

<section aria-labelledby="offers-title">
  <p class="back"><a href="#/energia">‹ Energia e spesa</a></p>
  <h2 id="offers-title">Offerte a prezzo fisso</h2>
  {#if error}
    <p class="empty-note">Errore: {error}</p>
  {:else if scan === undefined}
    <p class="empty-note">Caricamento…</p>
  {:else if scan === null}
    <p class="empty-note">Nessuna scansione finora: la prima arriva il venerdì alle 7:30.</p>
  {:else}
    {@const r = scan.result}
    {@const total = r.kwh.F1 + r.kwh.F2 + r.kwh.F3}
    <p class="hint">
      Scansione di {when.format(new Date(scan.at * 1000))}, sul file del Portale Offerte del {r.day.split('-').reverse().join('/')}. Tariffa attuale: {price(r.current.eurPerKwh, '03')}
      e {euro(r.current.fixedPerYear, 0)} l'anno, circa <strong>{euro(r.current.total, 0)} l'anno</strong> di bolletta intera. Consumo: {fmt(total, 0)} kWh dalla rete
      in un anno, {fmt(r.powerKw, 1)} kW.
    </p>
    <ol class="offers">
      {#each r.best as o (o.name + o.site)}
        <li>
          <div class="head">
            <a href={o.url} target="_blank" rel="noopener noreferrer"><strong>{o.name}</strong></a>
            <span class="site">{o.site}</span>
          </div>
          <div class="figure" class:better={o.diff < 0}>
            {euro(o.cost.total, 0)} l'anno · {signed(o.diff)} ({pct(o.pct)})
          </div>
          <div class="sub">
            energia {price(o.cost.eurPerKwh, o.bands)}, quota fissa {euro(o.cost.fixedPerYear, 0)} l'anno; prezzo fisso {o.durationMonths > 0
              ? `per ${o.durationMonths} mesi`
              : 'per una durata che il portale non indica'}; attivazione {[...new Set(o.channels.map((c) => CHANNELS[c] ?? c))].join(', ')}
          </div>
          {#if o.cost.discountNames.length > 0}
            <div class="sub">sconti contati ({euro(o.cost.discounts, 0)}): {o.cost.discountNames.join(', ')}</div>
          {/if}
          {#if o.withdrawalCharges !== null}
            <div class="sub warn">⚠ penale in caso di recesso anticipato{o.withdrawalCharges ? `: ${o.withdrawalCharges}` : ''}</div>
          {/if}
          {#if o.limiting.length > 0}
            <div class="sub">condizioni limitanti: {o.limiting.join(' / ')}</div>
          {/if}
        </li>
      {/each}
    </ol>
    <p class="hint">
      Su {r.counts.domestic} offerte domestiche nel file, {r.counts.fixed} a prezzo fisso e {r.counts.compared} confrontate; le variabili non sono considerate. La
      spesa è la bolletta intera del primo anno con le voci regolate in vigore; gli sconti contano solo senza condizioni o per bolletta elettronica e
      domiciliazione. Leggi le condizioni prima di cambiare: alcune limitazioni sono scritte solo nel testo.
    </p>
  {/if}
</section>

<style>
  .back {
    margin: 0 0 6px;
  }

  .offers {
    margin: 0;
    padding-left: 1.4em;
  }

  .offers li {
    padding: 10px 0;
    border-bottom: 1px solid var(--border);
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 8px;
    align-items: baseline;
  }

  .site,
  .sub {
    color: var(--muted);
    font-size: 0.85rem;
  }

  .figure {
    font-weight: 650;
    margin: 2px 0;
  }

  .figure.better {
    color: var(--ok);
  }

  .warn {
    color: var(--warn);
  }
</style>
