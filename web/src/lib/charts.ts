import uPlot from 'uplot';
import { zoomSpan, type Span } from '../period';
import { label, paramValue, SHORT_LABELS } from './catalog';
import { $, css, dateTime, duration, el, fmt } from './dom';
import { goBack, setPeriod } from './state';
import type { Series, StoredEvent } from './types';

/** Height of every time chart, in pixels. */
export const CHART_HEIGHT = 220;

export interface Line {
  key: string;
  color: string;
  dashed?: boolean;
  /** Legend name; default: the catalog label of `key`. */
  name?: string;
  /** Decimals in the legend (default 1). */
  digits?: number;
  /** Steps instead of slopes: for averages over an interval that starts at the timestamp. */
  stepped?: boolean;
  /** Area under the line, down to zero. */
  fill?: boolean;
  /** Bars from zero, starting at each timestamp and as wide as the step between timestamps. */
  bars?: boolean;
  /** Values shown in the legend instead of the plotted ones (a stacked series shows its own share). */
  legend?: readonly (number | null)[];
}

/** A colour variable with transparency, for areas: the variables hold #rrggbb values. */
export function withAlpha(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** The charts on screen, by the id of their container. */
export const plots = new Map<string, uPlot>();

/** Removes the charts of a section leaving the screen. */
export function destroyCharts(ids: readonly string[]): void {
  for (const id of ids) {
    plots.get(id)?.destroy();
    plots.delete(id);
  }
}

// The charts follow the width of their container.
let resizing: number | undefined;
window.addEventListener('resize', () => {
  clearTimeout(resizing);
  resizing = window.setTimeout(() => {
    for (const plot of plots.values()) {
      const width = plot.root.parentElement?.clientWidth;
      if (width) plot.setSize({ width, height: CHART_HEIGHT });
    }
  }, 150);
});

/**
 * Label of changes drawn on one line: each parameter once, with its chain of values
 * (a value set and set back a minute later reads "giorno 17,5→18→17,5").
 */
export function changeLabel(events: StoredEvent[]): string {
  const chains = new Map<string, number[]>();
  for (const e of events) {
    const key = String(e.data?.['key'] ?? '');
    const chain = chains.get(key);
    if (chain) chain.push(e.data?.['to'] as number);
    else chains.set(key, [e.data?.['from'] as number, e.data?.['to'] as number]);
  }
  return [...chains]
    .map(([key, values]) => `${SHORT_LABELS[key] ?? label(key)} ${values.map((v) => paramValue(key, v)).join('→')}`)
    .join(' · ');
}

/** Pixels below which two changes share one line and one label, instead of overlapping. */
export const CHANGE_MERGE_PX = 48;

/** Dashed vertical line at each parameter change, labelled with what changed. */
export function changeLines(changes: StoredEvent[]): uPlot.Plugin {
  const sorted = [...changes].sort((a, b) => a.ts - b.ts);
  return {
    hooks: {
      draw: [
        (u: uPlot) => {
          const ctx = u.ctx;
          const px = devicePixelRatio;
          const right = u.bbox.left + u.bbox.width;
          const groups: { x: number; events: StoredEvent[] }[] = [];
          for (const e of sorted) {
            const x = u.valToPos(e.ts, 'x', true);
            if (x < u.bbox.left || x > right) continue;
            const last = groups[groups.length - 1];
            if (last && x - last.x < CHANGE_MERGE_PX * px) last.events.push(e);
            else groups.push({ x, events: [e] });
          }
          ctx.save();
          ctx.strokeStyle = css('--change');
          ctx.fillStyle = css('--muted');
          ctx.setLineDash([4 * px, 4 * px]);
          ctx.lineWidth = px;
          ctx.font = `${11 * px}px system-ui, sans-serif`;
          ctx.textBaseline = 'top';
          for (const { x, events } of groups) {
            ctx.beginPath();
            ctx.moveTo(x, u.bbox.top);
            ctx.lineTo(x, u.bbox.top + u.bbox.height);
            ctx.stroke();
            // Label on the side with more room, shortened to fit.
            const onRight = right - x >= x - u.bbox.left;
            const room = (onRight ? right - x : x - u.bbox.left) - 8 * px;
            let text = changeLabel(events);
            while (text.length > 1 && ctx.measureText(text).width > room) text = `${text.slice(0, -2)}…`;
            ctx.textAlign = onRight ? 'left' : 'right';
            ctx.fillText(text, onRight ? x + 4 * px : x - 4 * px, u.bbox.top + 2 * px);
          }
          ctx.restore();
        },
      ],
    },
  };
}

export const hourMinute = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
export const dayMonth = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit' });

/** Italian tick labels: 24-hour times, `dd/mm` for whole days and at midnight. */
export function timeTicks(_u: uPlot, splits: number[], _axis: number, _space: number, increment: number): string[] {
  return splits.map((ts) => {
    const d = new Date(ts * 1000);
    const midnight = d.getHours() === 0 && d.getMinutes() === 0;
    return increment >= 86_400 || midnight ? dayMonth.format(d) : hourMinute.format(d);
  });
}

export function spanLength(sec: number): string {
  return sec >= 2 * 86_400 ? `${fmt(sec / 86_400)} g` : duration(sec);
}

/** While dragging, the span that will be shown, written on the highlighted band (on every chart: they are synced). */
export function selectionLabel(): uPlot.Plugin {
  let text: HTMLElement | undefined;
  const update = (u: uPlot) => {
    if (!text) return;
    const { left, width } = u.select;
    if (width <= 0) {
      text.textContent = '';
      return;
    }
    const span = zoomSpan(u.posToVal(left, 'x'), u.posToVal(left + width, 'x'));
    text.textContent = `${dateTime.format(new Date(span.from * 1000))} → ${dateTime.format(new Date(span.to * 1000))} · ${spanLength(span.to - span.from)}`;
  };
  return {
    hooks: {
      ready: [
        (u: uPlot) => {
          text = el('span', undefined, 'select-label');
          u.root.querySelector('.u-select')?.append(text);
        },
      ],
      setCursor: [update],
      setSelect: [update],
    },
  };
}

/**
 * Zoom picked by a drag. uPlot passes the mouse-up to every synced chart and each reports the same
 * selection: the first one counts, and the period changes once uPlot is done with all of them.
 */
export let pendingZoom: Span | null = null;

export function onSelect(u: uPlot): void {
  if (u.select.width <= 0 || pendingZoom) return;
  pendingZoom = zoomSpan(u.posToVal(u.select.left, 'x'), u.posToVal(u.select.left + u.select.width, 'x'));
  setTimeout(() => {
    const span = pendingZoom!;
    pendingZoom = null;
    // Every chart zooms at once on the data it has; the finer data of the new period follows.
    for (const plot of plots.values()) {
      plot.setSelect({ left: 0, top: 0, width: 0, height: 0 });
      plot.setScale('x', { min: span.from, max: span.to });
    }
    setPeriod(span);
  });
}

/**
 * `yRange` fixes the vertical scale (a percentage reads 0–100); default: fitted to the data.
 * `extra` adds plugins, e.g. bands behind the lines.
 */
export function drawChart(id: string, lines: Line[], series: Series, changes: StoredEvent[], span: Span, yRange?: [number, number], extra: uPlot.Plugin[] = []): void {
  const container = $(id);
  plots.get(id)?.destroy();
  plots.delete(id);
  // A late answer for a section no longer on screen: nothing to draw.
  if (!container.isConnected) return;
  container.replaceChildren();
  if (series.ts.length === 0) {
    container.append(el('p', 'Nessun dato nel periodo', 'empty'));
    return;
  }
  const axis = { stroke: css('--muted'), grid: { stroke: css('--border'), width: 1 }, ticks: { stroke: css('--border'), width: 1 } };
  const opts: uPlot.Options = {
    width: container.clientWidth,
    height: CHART_HEIGHT,
    scales: { x: { time: true, min: span.from, max: span.to }, ...(yRange ? { y: { range: yRange } } : {}) },
    cursor: {
      // Same crosshair and same drag band on all charts.
      sync: { key: 'period' },
      // The drag only selects: the period of the whole page changes (onSelect), not this chart's scale.
      drag: { x: true, y: false, setScale: false, dist: 5 },
      bind: {
        dblclick: () => (e: MouseEvent) => {
          if (e.button === 0) goBack();
          return null;
        },
      },
    },
    hooks: { setSelect: [onSelect] },
    series: [
      { label: 'Ora', value: (_u: uPlot, v: number | null) => (v === null ? '—' : dateTime.format(new Date(v * 1000))) },
      ...lines.map((l) => ({
        label: l.name ?? label(l.key),
        stroke: css(l.color),
        width: 1.5,
        ...(l.dashed ? { dash: [6, 4] } : {}),
        ...(l.stepped && uPlot.paths.stepped ? { paths: uPlot.paths.stepped({ align: 1 }) } : {}),
        ...(l.bars && uPlot.paths.bars ? { paths: uPlot.paths.bars({ align: 1, size: [1, Infinity], gap: 1 }), fill: withAlpha(css(l.color), 0.9), width: 0 } : {}),
        ...(l.fill ? { fill: withAlpha(css(l.color), 0.45) } : {}),
        spanGaps: false,
        points: { show: false },
        value: (_u: uPlot, v: number | null, _si: number, i: number | null) => fmt(l.legend && i !== null ? (l.legend[i] ?? null) : v, l.digits ?? 1),
      })),
    ],
    axes: [{ ...axis, values: timeTicks }, axis],
    plugins: [changeLines(changes), selectionLabel(), ...extra],
  };
  const data: uPlot.AlignedData = [series.ts, ...lines.map((l) => series.values[l.key] ?? [])];
  plots.set(id, new uPlot(opts, data, container));
}

/** Translucent bands behind the series, one per interval (recirculation-pump runs). */
export function bands(intervals: readonly { start: number; end: number }[], fill: string): uPlot.Plugin {
  return {
    hooks: {
      drawClear: [
        (u: uPlot) => {
          const { ctx } = u;
          const { top, height } = u.bbox;
          ctx.save();
          ctx.fillStyle = fill;
          for (const r of intervals) {
            const x0 = Math.round(u.valToPos(r.start, 'x', true));
            const x1 = Math.round(u.valToPos(r.end, 'x', true));
            // At least 2 px, so that a 5-minute run stays visible over a whole week.
            ctx.fillRect(x0, top, Math.max(2 * devicePixelRatio, x1 - x0), height);
          }
          ctx.restore();
        },
      ],
    },
  };
}
