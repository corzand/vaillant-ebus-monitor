<script lang="ts">
  import Card from '../../components/Card.svelte';
  import { comparison, comparisonDegrees, comparisonPoints, outdoorWarning, type Better, type Comparison } from '../../compare';
  import { euro } from '../../cost';
  import { OLD_SETUP } from '../../heating-view';
  import { duration, fmt, withUnit } from '../../lib/dom';
  import type { PeriodSummary } from '../../lib/types';

  /** The figures of the period: counter, yield, COP, kWh per degree-day, compressor, cycles, temperatures, cost. */
  let {
    s,
    perDegreeDay,
    cost,
    before = undefined,
  }: {
    s: PeriodSummary;
    perDegreeDay: { value: number; days: number } | null;
    /** The period compared with: undefined without a comparison (or while it loads), null when it has no data. */
    before?: { s: PeriodSummary; perDegreeDay: { value: number; days: number } | null } | null | undefined;
    /** The heat pump's share of the bill (SolarEdge and a tariff); undefined while it loads, null without. */
    cost: { eur: number; kwh: number | null } | null | undefined;
  } = $props();

  const shortDay = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit' });
  const dayLabel = (date: string) => shortDay.format(new Date(`${date}T12:00:00`));
  const hoursText = (sec: number) => (sec >= 48 * 3600 ? `${fmt(sec / 3600, 0)} h` : duration(sec));
  const YIELD_SOURCE: Record<string, string> = {
    display: 'come il display del modulo',
    power: 'dalla potenza termica',
    mixed: 'dal display del modulo e, dove manca, dalla potenza termica',
  };

  const c = $derived(s.counter);
  /** The other period's summary when it has readings; never compared as zeros. */
  const b = $derived(before && before.s.coverage > 0 ? before : null);
  function vs(now: number | null, then: (x: NonNullable<typeof before>) => number | null, better: Better, format: (v: number) => string, minBase?: number): Comparison | undefined {
    if (before === undefined) return undefined;
    return comparison(now, b ? then(b) : null, better, format, minBase);
  }
  const perDay = (x: PeriodSummary) => (x.counter.kwh !== null && x.counter.days > 0 ? x.counter.kwh / x.counter.days : null);
  const warning = $derived(b ? outdoorWarning(s.meanOutdoor, b.s.meanOutdoor) : null);
  const counterSub = $derived.by(() => {
    if (c.days === 0) return 'nessun giorno intero nel periodo: il contatore della centralina conta a giorni';
    const range = c.first && c.last ? (c.first === c.last ? dayLabel(c.first) : `${dayLabel(c.first)}–${dayLabel(c.last)}`) : '';
    return (
      `${c.days === 1 ? '1 giorno intero' : `${c.days} giorni interi`}, ${range}` +
      (c.withValue < c.days ? ` · ${c.withValue} con il dato` : '') +
      (c.powerCuts > 0 ? ' · con interruzioni di corrente' : '')
    );
  });

  const copSub = $derived.by(() => {
    if (s.cop !== null && s.model !== null && s.electricKwh !== null) {
      const compressor = s.model.perCompressorKwh > 0 ? `${fmt(s.compressorKwh)} × ${fmt(1 + s.model.perCompressorKwh, 2)}` : fmt(s.compressorKwh);
      return `su ≈ ${fmt(s.electricKwh)} kWh elettrici stimati: compressore ${compressor} + fissi ${fmt(s.model.fixedKw * 1000, 0)} W × ${fmt(s.hours, s.hours < 10 ? 1 : 0)} h`;
    }
    if (s.compressorKwh !== null && s.coverage < 0.9) return `letture per il ${fmt(s.coverage * 100, 0)}% del periodo: stima non calcolata`;
    if (s.model === null) return 'serve almeno un giorno del contatore per stimare i consumi a fermo';
    return 'mancano i dati di potenza o di resa';
  });

  const cycleSub = $derived.by(() => {
    const cy = s.cycles;
    const details: string[] = [];
    // A cycle with a gap in the readings has no trustworthy duration: say on how many the figures rest.
    if (cy.avgSec !== null) details.push(`durata media ${duration(cy.avgSec)}${cy.completeCount < cy.count ? ` (su ${cy.completeCount} completi)` : ''}`);
    if (cy.minSec !== null) details.push(`più corto ${duration(cy.minSec)}`);
    if (cy.completeCount > 0) details.push(cy.short === 0 ? 'nessuno sotto i 15 min' : `⚠ ${cy.short} sotto i 15 min`);
    return details.length > 0 ? details.join(' · ') : undefined;
  });
</script>

<div class="cards totals">
  <Card
    label="Energia elettrica (contatore)"
    value={c.kwh === null ? '—' : `${fmt(c.kwh, 0)} kWh`}
    sub={counterSub}
    tone="electric"
    compare={vs(perDay(s), (x) => perDay(x.s), 'lower', (v) => `${fmt(v, 1)} kWh al giorno`)}
  />
  <Card label="Resa termica" value={withUnit(s.yieldKwh, 'kWh')} sub={s.yieldSource === null ? 'nessun dato' : YIELD_SOURCE[s.yieldSource]} tone="thermal" />
  <Card label="COP stimato" value={s.cop === null ? '—' : `≈ ${fmt(s.cop)}`} sub={copSub} compare={vs(s.cop, (x) => x.s.cop, 'higher', (v) => fmt(v))} />
  <Card
    label="kWh per grado-giorno"
    value={perDegreeDay === null ? '—' : fmt(perDegreeDay.value, 2)}
    sub={perDegreeDay === null
      ? 'serve almeno un giorno intero con contatore e meteo'
      : `su ${perDegreeDay.days === 1 ? '1 giorno' : `${perDegreeDay.days} giorni`} · vecchio assetto ${fmt(OLD_SETUP.kwhPerDegreeDay, 2)}`}
    compare={vs(perDegreeDay?.value ?? null, (x) => x.perDegreeDay?.value ?? null, 'lower', (v) => fmt(v, 2))}
  />
  <Card
    label="Compressore acceso"
    value={s.runningSec === null ? '—' : hoursText(s.runningSec)}
    sub={s.runningShare === null ? undefined : `${fmt(s.runningShare * 100, 0)}% del tempo`}
    compare={before === undefined ? undefined : comparisonPoints(s.runningShare, b?.s.runningShare ?? null, 'none')}
  />
  <Card
    label="Cicli"
    value={String(s.cycles.count)}
    sub={cycleSub}
    tone={s.cycles.short > 0 ? 'warn' : undefined}
    compare={before === undefined
      ? undefined
      : b
        ? { text: `erano ${b.s.cycles.count}, ${b.s.cycles.short === 0 ? 'nessuno' : b.s.cycles.short} sotto i 15 min`, tone: s.cycles.short < b.s.cycles.short ? 'better' : s.cycles.short > b.s.cycles.short ? 'worse' : 'none' }
        : { text: 'nessun dato per il confronto', tone: 'none' }}
  />
  <Card
    label="Mandata media"
    value={withUnit(s.meanFlowRunning, '°C')}
    sub="a compressore acceso"
    compare={before === undefined ? undefined : comparisonDegrees(s.meanFlowRunning, b?.s.meanFlowRunning ?? null, 'lower')}
  />
  <Card
    label="Esterna media"
    value={withUnit(s.meanOutdoor, '°C')}
    sub={s.degreeDays === null ? undefined : `${fmt(s.degreeDays)} gradi-giorno${s.meanOutdoorSource === 'sensor' ? ' · dalla sonda' : ''}`}
    compare={before === undefined ? undefined : comparisonDegrees(s.meanOutdoor, b?.s.meanOutdoor ?? null, 'none')}
  />
  {#if cost !== null}
    <Card
      label="Spesa attribuita"
      value={cost === undefined ? '…' : euro(cost.eur, 2)}
      sub={cost === undefined ? 'in calcolo' : `IVA inclusa${cost.kwh !== null ? ` · su ${fmt(cost.kwh)} kWh misurati dalla potenza` : ''}`}
      href="#/energia"
    />
  {/if}
</div>
{#if s.compressorKwh !== null && s.coverage < 0.9}
  <p class="hint">Letture per il {fmt(s.coverage * 100, 0)}% del periodo: i totali sono parziali.</p>
{/if}
{#if before !== undefined}
  <p class="hint">
    {#if b === null}
      Nessuna lettura del bus nel periodo di confronto.
    {:else}
      Il contatore si confronta in kWh al giorno, perché i giorni interi dei due periodi possono essere diversi.
      {#if b.s.coverage < 0.9}Il periodo di confronto ha letture per il {fmt(b.s.coverage * 100, 0)}% del tempo.{/if}
      {#if warning}{warning}{/if}
    {/if}
  </p>
{/if}
