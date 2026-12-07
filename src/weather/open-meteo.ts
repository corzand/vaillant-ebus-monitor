import type { UnixSeconds } from '../analytics/types.ts';
import type { Db } from '../store/db.ts';

export interface Location {
  latitude: number;
  longitude: number;
}

/** Example location (Bologna city centre): set WEATHER_LATITUDE and WEATHER_LONGITUDE for your home. */
export const DEFAULT_LOCATION: Location = { latitude: 44.494, longitude: 11.343 };

export interface HourlyTemp {
  ts: UnixSeconds;
  temp: number;
}

type Fetch = typeof fetch;

/** Parses an Open-Meteo answer requested with `hourly=temperature_2m&timeformat=unixtime`. */
export function parseHourly(body: unknown): HourlyTemp[] {
  const hourly = (body as { hourly?: { time?: unknown; temperature_2m?: unknown } } | null)?.hourly;
  const times = hourly?.time;
  const temps = hourly?.temperature_2m;
  if (!Array.isArray(times) || !Array.isArray(temps) || times.length !== temps.length) throw new Error('Unexpected Open-Meteo answer');
  const result: HourlyTemp[] = [];
  times.forEach((t, i) => {
    const temp = temps[i];
    if (typeof t === 'number' && typeof temp === 'number') result.push({ ts: t, temp });
  });
  return result;
}

async function get(url: string, fetchFn: Fetch): Promise<HourlyTemp[]> {
  const response = await fetchFn(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Open-Meteo HTTP ${response.status}`);
  return parseHourly(await response.json());
}

/** Last 7 days plus today, hourly; only past hours are returned (no forecasts). */
export async function fetchRecent(location: Location, now: UnixSeconds, fetchFn: Fetch = fetch): Promise<HourlyTemp[]> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${location.latitude}&longitude=${location.longitude}&hourly=temperature_2m&past_days=7&forecast_days=1&timeformat=unixtime`;
  return (await get(url, fetchFn)).filter((h) => h.ts <= now);
}

/** Hourly forecast for today and tomorrow (local days of the location), past hours included. */
export async function fetchForecast(location: Location, fetchFn: Fetch = fetch): Promise<HourlyTemp[]> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${location.latitude}&longitude=${location.longitude}&hourly=temperature_2m&forecast_days=2&timezone=Europe%2FRome&timeformat=unixtime`;
  return get(url, fetchFn);
}

/** Historical hourly temperatures between two dates (YYYY-MM-DD, inclusive), from the archive API. */
export async function fetchArchive(location: Location, startDate: string, endDate: string, fetchFn: Fetch = fetch): Promise<HourlyTemp[]> {
  const url = `https://archive-api.open-meteo.com/v1/archive?latitude=${location.latitude}&longitude=${location.longitude}&start_date=${startDate}&end_date=${endDate}&hourly=temperature_2m&timeformat=unixtime`;
  return get(url, fetchFn);
}

export function storeWeather(db: Db, rows: readonly HourlyTemp[]): number {
  const insert = db.prepare('INSERT OR REPLACE INTO weather (ts, temp) VALUES (?, ?)');
  for (const r of rows) insert.run(r.ts, r.temp);
  return rows.length;
}
