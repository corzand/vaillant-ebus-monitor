import type { Acquisition } from '../acquisition/acquisition.ts';
import type { TimeKeeper } from '../acquisition/time-keeper.ts';
import { localDate } from '../analytics/time.ts';
import type { UnixSeconds } from '../analytics/types.ts';
import type { Config } from '../config.ts';
import type { ClockSync } from '../control/clock-sync.ts';
import type { ModulationTest } from '../control/modulation-test.ts';
import type { RestartTest } from '../control/restart-test.ts';
import type { Logger } from '../log.ts';
import { downtimeBeforeStart, formatTime, type Heartbeat } from '../monitor/heartbeat.ts';
import type { Notifier } from '../notify/notifier.ts';
import type { ChargingTagger } from '../solaredge/charging.ts';
import type { SolarSync } from '../solaredge/sync.ts';
import { GLANCE_SEC, RECIRC_DEVICE, runPlugRetention, type PlugReader } from '../tuya/reader.ts';
import { RECIRC_ON_W } from '../tuya/summary.ts';
import type { RecircAlert } from '../tuya/recirc-alert.ts';
import type { OutletGuard } from '../control/outlet-guard.ts';
import { runBathRetention, type HueTemperature } from '../hue/temperature.ts';
import { runRecircRetention } from '../recirc/store.ts';
import { buildDailyReport } from '../report/build.ts';
import { anomalyLabel, formatDailyReport } from '../report/format.ts';
import { runHourTotals } from '../report/period.ts';
import type { Db } from '../store/db.ts';
import { insertEvent } from '../store/queries.ts';
import type { Store } from '../store/store.ts';
import { fetchForecast, fetchRecent, storeWeather, type HourlyTemp } from '../weather/open-meteo.ts';
import { runAnalysis, runRetention, type LowRegimeEvent } from './analysis.ts';
import { runHourlyAggregation } from './hourly.ts';
import { formatOffersMail, scanOffers, storeScan } from '../offers/scan.ts';
import { fetchAreraMonths, storeRegulatedMonths, type TariffSource } from '../tariff/arera.ts';
import type { TahomaWatch } from '../tahoma/watch.ts';
import { dailyAt, everyMinutes, everySeconds, hourlyAt, weeklyAt } from './schedule.ts';

/** Anomalies worth an email as soon as they appear; the others go in the daily report. */
const URGENT_ANOMALIES = new Set(['heater_on', 'controller_error']);
/** Shutdown threshold assumed until the parameter has been read (brief: 16 °C). */
const DEFAULT_OUTDOOR_SHUTDOWN = 16;

export interface JobDeps {
  db: Db;
  store: Store;
  acquisition: Acquisition;
  timeKeeper: TimeKeeper;
  notifier: Notifier;
  heartbeat: Heartbeat;
  config: Config;
  log: Logger;
  processKeys: readonly string[];
  /** Present only when CLOCK_SYNC=on. */
  clockSync?: ClockSync;
  /** Present only when RESTART_TEST=on. */
  restartTest?: RestartTest;
  /** Present only when MODULATION_TEST=on. */
  modulationTest?: ModulationTest;
  /** Present only when the SolarEdge settings are there. */
  solar?: SolarSync;
  /** Car charging recognised in the house consumption: present only with SolarEdge and EV_CARS. */
  charging?: ChargingTagger;
  /** The plugs with settings (water heater, recirculation pump, electric radiator). */
  plugs?: readonly PlugReader[];
  /** The bathroom's temperature: present only with the HUE_* settings. */
  bathTemp?: HueTemperature;
  /** Email when the TaHoma stops answering: present only with its TAHOMA_* settings. */
  tahomaWatch?: TahomaWatch;
  /** Email when the recirculation pump stays on too long: present only with its plug or outlet. */
  recircAlert?: RecircAlert;
  /** Present only when DHW_OUTLET_GUARD=on. */
  outletGuard?: OutletGuard;
  /** The tariff in use, whose regulated charges follow ARERA's monthly file with TARIFF_REGULATED=arera. */
  tariff?: TariffSource;
}

/** Periodic jobs. Each one is skipped while the clock is not synchronised and never throws. */
export class Jobs {
  private readonly d: JobDeps;
  private readonly cancels: (() => void)[] = [];

  constructor(deps: JobDeps) {
    this.d = deps;
  }

  start(): void {
    this.cancels.push(
      everyMinutes(5, 1, () => void this.heartbeat()),
      everyMinutes(15, 2, () => this.run('analysis', () => this.analysis())),
      hourlyAt(7, () => this.run('hourly aggregation', () => this.hourly())),
      hourlyAt(20, () => void this.weather()),
      dailyAt(8, 5, () => void this.dailyReport()),
      dailyAt(3, 30, () => this.run('retention', () => this.retention())),
      everyMinutes(15, 4, () => void this.controllerClock()),
      everyMinutes(5, 3, () => void this.restartTest()),
      everyMinutes(5, 2, () => void this.modulationTest()),
      // Every hour, but SolarSync updates only every SOLAREDGE_INTERVAL_MIN (credits are limited).
      hourlyAt(37, () => void this.solar()),
      everyMinutes(1, 0, () => void this.plugs()),
      everyMinutes(1, 0, () => void this.bathTemp()),
      everyMinutes(15, 8, () => void this.tahoma()),
      // The recirculation pump runs a few minutes: its start and stop are wanted to the second, not to the minute.
      everySeconds(GLANCE_SEC, () => void this.recircGlance()),
      // New offers mostly start on Tuesday, Thursday or Friday at midnight; the portal's file of the day is out at 01:00.
      weeklyAt(5, 7, 30, () => void this.offers()),
      // ARERA publishes a month's regulated charges a few days after it ends: a small file, read daily.
      dailyAt(6, 20, () => void this.regulatedCharges()),
    );
    void this.startup();
  }

  stop(): void {
    for (const cancel of this.cancels) cancel();
  }

  hourly(): void {
    const now = this.now();
    if (now === null) return;
    this.d.acquisition.flush();
    const written = runHourlyAggregation(this.d.db, this.d.processKeys, now);
    if (written > 0) this.d.log('info', 'hourly aggregates updated', { written });
    // Totals of each hour, for the period totals of long spans (all past hours at the first run).
    const hours = runHourTotals(this.d.db, now);
    if (hours > 1) this.d.log('info', 'hour totals updated', { hours });
  }

  analysis(): void {
    const now = this.now();
    if (now === null) return;
    this.d.acquisition.flush();
    const result = runAnalysis(this.d.db, now, this.outdoorShutdown());
    for (const s of result.newLowRegimes) {
      this.d.log('info', 'low regime', { ...s });
      const mail = lowRegimeMail(s);
      void this.d.notifier.send(mail.subject, mail.text);
    }
    for (const a of result.newAnomalies) {
      this.d.log('warn', 'anomaly', { kind: a.kind, start: a.start, end: a.end });
      if (URGENT_ANOMALIES.has(a.kind)) {
        void this.d.notifier.send(`anomalia: ${anomalyLabel(a.kind)}`, `Rilevata alle ${formatTime(a.start)}: ${anomalyLabel(a.kind)}.\nControlla la dashboard e i display dell'impianto.`);
      }
    }
  }

  async weather(): Promise<void> {
    const now = this.now();
    if (now === null) return;
    try {
      const stored = storeWeather(this.d.db, await fetchRecent(this.d.config.weatherLocation, now));
      this.d.log('debug', 'weather updated', { hours: stored });
    } catch (err) {
      // Retried at the next hour; the 7 days returned each time also fill earlier gaps.
      this.d.log('warn', 'weather update failed', { error: (err as Error).message });
    }
  }

  async dailyReport(): Promise<void> {
    const now = this.now();
    if (now === null) return;
    try {
      this.d.acquisition.flush();
      this.analysis();
      let forecast: HourlyTemp[] = [];
      try {
        forecast = await fetchForecast(this.d.config.weatherLocation);
      } catch (err) {
        this.d.log('warn', 'weather forecast failed', { error: (err as Error).message });
      }
      const report = buildDailyReport(this.d.db, localDate(now), undefined, forecast);
      const mail = formatDailyReport(report);
      this.d.log('info', 'daily report', { date: report.date });
      await this.d.notifier.send(mail.subject, mail.text);
    } catch (err) {
      this.d.log('error', 'daily report failed', { error: (err as Error).message });
    }
    // After the daily report, which stores yesterday's controller counter step used by the comparison.
    if (this.d.modulationTest) {
      try {
        const result = await this.d.modulationTest.morning();
        if (result.sent) this.d.log('info', 'modulation test morning email sent');
      } catch (err) {
        this.d.log('error', 'modulation test morning email failed', { error: (err as Error).message });
      }
    }
  }

  retention(): void {
    const now = this.now();
    if (now === null) return;
    const deleted =
      runRetention(this.d.db, now, this.d.config.rawRetentionDays) +
      runPlugRetention(this.d.db, now, this.d.config.rawRetentionDays) +
      runRecircRetention(this.d.db, now, this.d.config.rawRetentionDays) +
      runBathRetention(this.d.db, now, this.d.config.rawRetentionDays);
    if (deleted > 0) this.d.log('info', 'old minute readings deleted', { deleted });
  }

  /** Sets the VRC 700 clock when it is more than 10 minutes off (only with CLOCK_SYNC=on). */
  async controllerClock(): Promise<void> {
    if (!this.d.clockSync || this.now() === null) return;
    try {
      const result = await this.d.clockSync.check();
      if (result.action !== 'none') this.d.log('info', 'controller clock check', result);
    } catch (err) {
      this.d.log('error', 'controller clock check failed', { error: (err as Error).message });
    }
  }

  /** One step of the restart test (only with RESTART_TEST=on): switches ZONE 1 off and back to day. */
  async restartTest(): Promise<void> {
    if (!this.d.restartTest || this.now() === null) return;
    try {
      this.d.acquisition.flush();
      const result = await this.d.restartTest.tick(this.outdoorShutdown());
      if (result.action === 'idle' || result.action === 'waiting') this.d.log('debug', 'restart test', result);
      else this.d.log('info', 'restart test', result);
    } catch (err) {
      this.d.log('error', 'restart test failed', { error: (err as Error).message });
    }
  }

  /** One step of the room-modulation test (only with MODULATION_TEST=on): sets, checks and restores three settings. */
  async modulationTest(): Promise<void> {
    if (!this.d.modulationTest || this.now() === null) return;
    try {
      this.d.acquisition.flush();
      const result = await this.d.modulationTest.tick();
      if (result.action === 'idle' || result.action === 'running') this.d.log('debug', 'modulation test', result);
      else this.d.log('info', 'modulation test', result);
    } catch (err) {
      this.d.log('error', 'modulation test failed', { error: (err as Error).message });
    }
  }

  /** One reading of each plug (only those with TUYA_DHW_* / TUYA_RECIRC_* / SHELLY_RADIATOR_* settings). */
  async plugs(): Promise<void> {
    const now = this.now();
    if (!this.d.plugs?.length || now === null) return;
    await Promise.all(this.d.plugs.map((plug) => plug.tick(now)));
    // On the readings just made; the clock again, because a reading may have taken most of the minute.
    const after = this.now() ?? now;
    for (const [name, check] of [
      ['recirculation alert', () => this.d.recircAlert?.check(after)],
      ['water heater outlet guard', () => this.d.outletGuard?.check(after)],
    ] as const) {
      try {
        await check();
      } catch (err) {
        this.d.log('error', `${name} failed`, { error: (err as Error).message });
      }
    }
  }

  /** The bathroom's temperature from the Hue sensor (only with HUE_* settings). */
  async bathTemp(): Promise<void> {
    const now = this.now();
    if (this.d.bathTemp && now !== null) await this.d.bathTemp.tick(now);
  }

  /** Whether the TaHoma still answers (only with TAHOMA_* settings). */
  async tahoma(): Promise<void> {
    const now = this.now();
    if (!this.d.tahomaWatch || now === null) return;
    try {
      await this.d.tahomaWatch.check(now);
    } catch (err) {
      this.d.log('error', 'tahoma check failed', { error: (err as Error).message });
    }
  }

  async recircGlance(): Promise<void> {
    const plug = this.d.plugs?.find((p) => p.device === RECIRC_DEVICE);
    const now = this.now();
    if (plug && now !== null) await plug.glance(now, RECIRC_ON_W);
  }

  /** Photovoltaic quarters from the SolarEdge cloud (read only), when due. Not run at start-up. */
  async solar(): Promise<void> {
    const now = this.now();
    if (!this.d.solar || now === null) return;
    try {
      const result = await this.d.solar.tick(now);
      if (result.action === 'failed') this.d.log('warn', 'solaredge update failed', { error: result.error });
      else if (result.action !== 'waiting') this.d.log(result.action === 'updated' ? 'debug' : 'info', 'solaredge update', result);
      if (result.action === 'updated') this.charging();
    } catch (err) {
      this.d.log('error', 'solaredge update failed', { error: (err as Error).message });
    }
  }

  /**
   * The weekly scan of the Portale Offerte, mailed: the cheapest fixed-price offers against the
   * current tariff. Tried again an hour later when the portal does not answer, then reported.
   */
  async offers(attempt = 1): Promise<void> {
    const { offers, tariff, solarEdge } = this.d.config;
    const now = this.now();
    if (!offers || !tariff || !this.d.solar || now === null) return;
    try {
      const result = await scanOffers({ db: this.d.db, tariff, offers, ...(solarEdge?.gridCorrection ? { gridCorrection: solarEdge.gridCorrection } : {}) }, now);
      this.d.log('info', 'offers scanned', { day: result.day, compared: result.counts.compared, current: Math.round(result.current.total), best: result.best[0] ? Math.round(result.best[0].cost.total) : null });
      storeScan(this.d.db, result, now);
      const mail = formatOffersMail(result);
      await this.d.notifier.send(mail.subject, mail.text);
    } catch (err) {
      const error = (err as Error).message;
      this.d.log('warn', 'offers scan failed', { attempt, error });
      if (attempt < 2) setTimeout(() => void this.offers(attempt + 1), 3600_000).unref();
      else await this.d.notifier.send('offerte luce: scansione non riuscita', `La scansione settimanale del Portale Offerte non è riuscita: ${error}. Riprova la settimana prossima.`);
    }
  }

  /** ARERA's monthly regulated charges, stored when new or corrected; the tariff then uses them. */
  async regulatedCharges(): Promise<void> {
    const arera = this.d.config.regulatedFromArera;
    const now = this.now();
    if (!arera || !this.d.tariff || now === null) return;
    try {
      const { months, errors } = await fetchAreraMonths(now, fetch, arera.url);
      if (errors.length > 0) this.d.log('warn', 'ARERA regulated charges: sheets not read', { errors });
      const changed = storeRegulatedMonths(this.d.db, months, now);
      if (changed.length > 0) {
        this.d.tariff.invalidate();
        this.d.log('info', 'ARERA regulated charges updated', { months: changed, latest: months.at(-1)?.month });
      }
    } catch (err) {
      this.d.log('warn', 'ARERA regulated charges not read', { error: (err as Error).message });
    }
  }

  /** Car charging recognised again on the new quarters (the whole history when the rules changed). */
  charging(): void {
    if (!this.d.charging) return;
    try {
      const result = this.d.charging.update();
      if (result) this.d.log(result.full ? 'info' : 'debug', 'car charging recognised', { ...result });
    } catch (err) {
      this.d.log('error', 'car charging recognition failed', { error: (err as Error).message });
    }
  }

  async heartbeat(): Promise<void> {
    const now = this.now();
    if (now === null) return;
    await this.d.heartbeat.beat(this.d.acquisition.health(), now);
  }

  private async startup(): Promise<void> {
    const now = this.now();
    if (now === null) return;
    this.recordVersion(now);
    const gap = downtimeBeforeStart(this.d.db, now, 3600);
    if (gap) {
      await this.d.notifier.send(
        'ripartito dopo un fermo',
        `Nessun dato registrato dalle ${formatTime(gap.start)} alle ${formatTime(gap.end)} (Pi spento o app ferma).\nI contatori di energia, ore e avvii recuperano i totali di quel periodo.`,
      );
    }
    this.run('hourly aggregation', () => this.hourly());
    // At the first start with new rules or settings, the whole history (a year takes well under a second).
    this.charging();
    await this.weather();
    await this.regulatedCharges();
    await this.controllerClock();
    // A test left open by a restart (a deploy during the test) is closed here, when due.
    await this.restartTest();
    await this.modulationTest();
  }

  /** A `deploy` event each time a new version starts (APP_VERSION is set at image build time). */
  private recordVersion(now: UnixSeconds): void {
    const version = process.env['APP_VERSION'];
    if (!version) return;
    const last = this.d.db.prepare(`SELECT json_extract(data, '$.version') AS v FROM events WHERE kind = 'deploy' ORDER BY ts DESC, id DESC LIMIT 1`).get() as
      | { v: string }
      | undefined;
    if (last?.v !== version) insertEvent(this.d.db, 'deploy', now, { version });
  }

  private outdoorShutdown(): number {
    return this.d.store.currentParameters().get('outdoorShutdownTemp') ?? DEFAULT_OUTDOOR_SHUTDOWN;
  }

  private now(): UnixSeconds | null {
    return this.d.timeKeeper.toUnix(this.d.timeKeeper.stamp());
  }

  private run(name: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.d.log('error', `${name} failed`, { error: (err as Error).message });
    }
  }
}

/** Email for a low-regime stretch: rare so far (18 Nov and 3 Dec 2026), collected to find out what triggers it. */
export function lowRegimeMail(s: LowRegimeEvent): { subject: string; text: string } {
  const min = Math.round((s.end - s.start) / 60);
  const length = min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
  const kw = s.steadyKw.toLocaleString('it-IT', { maximumFractionDigits: 2 });
  const outdoor = s.outdoorTemp === null ? 'non nota' : `${s.outdoorTemp.toLocaleString('it-IT')} °C`;
  return {
    subject: `regime basso per ${length}`,
    text:
      `La pompa di calore ha lavorato in regime basso dalle ${formatTime(s.start)} alle ${formatTime(s.end)} (${length}), a ${kw} kW elettrici invece dei soliti 0,5–0,6.\n` +
      `Temperatura esterna media: ${outdoor}. ${s.afterDefrost ? 'È partito subito dopo uno sbrinamento.' : 'Non è partito dopo uno sbrinamento.'}\n` +
      'Nessuna azione richiesta: serve a raccogliere i casi per capire cosa lo fa scattare.',
  };
}
