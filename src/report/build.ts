import { ANALYSIS_COLUMNS } from '../analytics/process-row.ts';
import { HOME_TIME_ZONE, reportWindow } from '../analytics/time.ts';
import type { Db } from '../store/db.ts';
import { seriesRaw } from '../store/queries.ts';
import { computeDailyReport, type DailyReport } from './daily.ts';
import { checkForecast, counterRatio, FORECAST_HISTORY_DAYS, forecastWindow } from './forecast.ts';

const COUNTER_COLUMNS = ['electricEnergyTotal', 'electricEnergyMonth', 'compressorHours', 'compressorStarts'] as const;

/** The day after `date` (YYYY-MM-DD). */
export function nextDate(date: string): string {
  return shiftDate(date, 1);
}

/** The day before `date` (YYYY-MM-DD). */
export function previousDate(date: string): string {
  return shiftDate(date, -1);
}

function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function columnsOf(db: Db, table: 'process' | 'counters'): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
}

/**
 * Computes the report published on `date` (YYYY-MM-DD, local) from the database and stores it.
 * `forecastHourly`: Open-Meteo hourly forecast covering the next window (empty = no forecast).
 */
export function buildDailyReport(
  db: Db,
  date: string,
  timeZone: string = HOME_TIME_ZONE,
  forecastHourly: readonly { ts: number; temp: number }[] = [],
): DailyReport {
  const window = reportWindow(date, timeZone);
  // The calendar day before `date` (00–24), whose consumption the controller adds just after midnight.
  const counterDay = { date: previousDate(date), window: reportWindow(date, timeZone, 0) };
  const from = Math.min(window.start - 6 * 3600, counterDay.window.start);
  const processCols = ANALYSIS_COLUMNS.filter((c) => columnsOf(db, 'process').has(c));
  const counterCols = COUNTER_COLUMNS.filter((c) => columnsOf(db, 'counters').has(c));

  // Six hours before the window, so that a cycle running at the start has its real start; and the whole counter day.
  const process = seriesRaw(db, 'process', processCols, from, window.end);
  // Counters every 15 minutes: start from the reading just before the window, end with the one at its end.
  const counters = seriesRaw(db, 'counters', counterCols, window.start - 900, window.end + 1);
  const weather = db.prepare('SELECT ts, temp FROM weather WHERE ts >= ? AND ts < ? ORDER BY ts').all(counterDay.window.start, window.end) as { ts: number; temp: number }[];
  const anomalies = Object.fromEntries(
    (db
      .prepare(`SELECT json_extract(data, '$.kind') AS k, count(*) AS n FROM events WHERE kind = 'anomaly' AND ts >= ? AND ts < ? GROUP BY k`)
      .all(window.start, window.end) as { k: string; n: number }[]).map((r) => [r.k, r.n]),
  );
  const history = (db.prepare('SELECT data FROM daily_reports WHERE date < ? ORDER BY date DESC LIMIT ?').all(date, FORECAST_HISTORY_DAYS) as { data: string }[]).map(
    (r) => JSON.parse(r.data) as DailyReport,
  );
  const previous = history[0] ?? null;

  const report = computeDailyReport({
    date,
    window,
    counterDay,
    process,
    counters,
    weather: weather.map((w) => ({ ts: w.ts, temp: w.temp })),
    anomalies,
    previous,
  });
  report.counterRecent = counterRatio([report, ...history]);
  report.forecastCheck = checkForecast(previous, report);
  // Forecast of today, 00–24: tomorrow's report holds its counter step.
  report.forecast = forecastWindow([report, ...history], forecastHourly, reportWindow(nextDate(date), timeZone, 0));
  db.prepare('INSERT OR REPLACE INTO daily_reports (date, data) VALUES (?, ?)').run(date, JSON.stringify(report));
  return report;
}
