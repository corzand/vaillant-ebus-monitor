/**
 * Open data of ARERA's Portale Offerte (www.ilportaleofferte.it): every night, around 01:00, the
 * free-market electricity offers of the day (XML, ~20 MB) and the regulated charges in force (CSV).
 */

export const PORTAL_URL = 'https://www.ilportaleofferte.it/portaleOfferte/resources/opendata/csv';
const USER_AGENT = 'home-energy-monitor';

/** Addresses of the files of a day (YYYY-MM-DD); month folders are not zero-padded (`2026_3`). */
export function portalUrls(day: string, base = PORTAL_URL): { offers: string; params: string } {
  const [y, m, d] = day.split('-') as [string, string, string];
  const folder = `${y}_${Number(m)}`;
  const stamp = `${y}${m}${d}`;
  return {
    offers: `${base}/offerteML/${folder}/PO_Offerte_E_MLIBERO_${stamp}.xml`,
    params: `${base}/parametriML/${folder}/PO_Parametri_Mercato_Libero_E_${stamp}.csv`,
  };
}

/** The regulated values of the parameters file, by name (e.g. `cdispd`, `sigma1`, `iva_c`). */
export function parseParams(csv: string): Map<string, number> {
  const params = new Map<string, number>();
  for (const line of csv.split(/\r?\n/).slice(1)) {
    const [name, value] = line.split(',', 2);
    const n = Number(value);
    if (name && value !== undefined && value.trim() !== '' && Number.isFinite(n)) params.set(name.trim(), n);
  }
  return params;
}

export interface PortalDay {
  /** The day of the files used (today's, or the latest of the days before). */
  day: string;
  offersXml: string;
  params: Map<string, number>;
}

/** Local calendar day `days` before `day`. */
function dayBefore(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);
}

/** Downloads the files of `today`, or of up to 3 days before when they are not there yet. */
export async function fetchPortal(today: string, fetchFn: typeof fetch = fetch, base = PORTAL_URL, timeoutMs = 120_000): Promise<PortalDay> {
  const errors: string[] = [];
  for (let back = 0; back <= 3; back++) {
    const day = dayBefore(today, back);
    const urls = portalUrls(day, base);
    try {
      const get = async (url: string) => {
        const response = await fetchFn(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.text();
      };
      const offersXml = await get(urls.offers);
      const params = parseParams(await get(urls.params));
      if (!offersXml.includes('<offerta>') || params.size === 0) throw new Error('empty files');
      return { day, offersXml, params };
    } catch (err) {
      errors.push(`${day}: ${(err as Error).message}`);
    }
  }
  throw new Error(`Portale Offerte not reachable (${errors.join('; ')})`);
}
