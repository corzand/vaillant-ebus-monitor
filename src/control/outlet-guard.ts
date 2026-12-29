import type { UnixSeconds } from '../analytics/types.ts';
import type { Logger } from '../log.ts';
import { formatTime } from '../monitor/heartbeat.ts';
import type { Notifier } from '../notify/notifier.ts';
import type { Db } from '../store/db.ts';
import { insertEvent } from '../store/queries.ts';
import type { PlugReader } from '../tuya/reader.ts';
import type { PowerStrip } from '../tuya/strip.ts';

/**
 * Keeps the water heater's outlet on the power strip switched on: found off by hand, by the app of the
 * strip or by a voice assistant, it is switched on again, with an email. The fifth write of the app,
 * approved by the user on 29 December 2026, and only ever "on": PowerStrip.turnOnWaterHeater takes no
 * other value. It exists only with DHW_OUTLET_GUARD=on in the environment.
 */

/** Readings in a row (one a minute) with the outlet off before it is switched on. */
const OFF_READINGS = 2;
/** A reading older than this says nothing about now. */
const FRESH_SEC = 120;
/**
 * At most this many times in 24 hours: past that something keeps switching it off (an automation, a
 * protection), and going on would start and stop the compressor again and again.
 */
export const MAX_PER_DAY = 3;
const DAY_SEC = 86_400;

export type GuardResult = 'none' | 'on_again' | 'failed' | 'fault' | 'limit';

export interface OutletGuardDeps {
  db: Db;
  /** The water heater's reader: its minute readings carry the state of the outlet. */
  reader: Pick<PlugReader, 'status'>;
  strip: Pick<PowerStrip, 'waterHeaterState' | 'turnOnWaterHeater'>;
  notifier: Notifier;
  log: Logger;
}

export class OutletGuard {
  private readonly d: OutletGuardDeps;
  private seenTs: UnixSeconds = 0;
  private offSince: UnixSeconds | null = null;
  private offReadings = 0;
  /** The kind of trouble already told by email while the outlet has been off. */
  private told: GuardResult | null = null;

  constructor(deps: OutletGuardDeps) {
    this.d = deps;
  }

  /** After each minute reading. */
  async check(now: UnixSeconds): Promise<GuardResult> {
    const { lastReading, lastReadingTs } = this.d.reader.status();
    if (lastReading?.on === undefined || lastReadingTs === null || lastReadingTs === this.seenTs || now - lastReadingTs > FRESH_SEC) return 'none';
    this.seenTs = lastReadingTs;
    if (lastReading.on) {
      if (this.told) this.d.log('info', 'water heater outlet on again, not by the guard', { offSince: this.offSince });
      this.reset();
      return 'none';
    }
    this.offSince ??= lastReadingTs;
    if (++this.offReadings < OFF_READINGS) return 'none';
    if (this.recent(now) >= MAX_PER_DAY) return this.trouble('limit');
    try {
      // Asked again just before: someone may have switched it on meanwhile, or the strip may have tripped.
      const state = await this.d.strip.waterHeaterState();
      if (state.on) return 'none';
      if (state.fault !== 0) return await this.trouble('fault');
      if (!(await this.d.strip.turnOnWaterHeater())) return await this.trouble('failed');
    } catch (err) {
      this.d.log('warn', 'water heater outlet command failed', { error: (err as Error).message });
      return this.trouble('failed');
    }
    const since = this.offSince;
    insertEvent(this.d.db, 'dhw_outlet', since, {}, now);
    this.d.log('warn', 'water heater outlet switched on again', { offSince: since });
    this.reset();
    await this.d.notifier.send(
      'bollitore: presa spenta, l\'ho riaccesa',
      `La presa del bollitore risultava spenta dalle ${formatTime(since)}. Il Pi l'ha riaccesa alle ${formatTime(now)}.\n` +
        'Se non l\'hai spenta tu, controlla i pulsanti della ciabatta e le automazioni della sua app.\n' +
        'Per lavorare sul bollitore stacca la spina o togli corrente dal quadro: l\'interruttore della ciabatta viene riacceso.',
    );
    return 'on_again';
  }

  private reset(): void {
    this.offSince = null;
    this.offReadings = 0;
    this.told = null;
  }

  private recent(now: UnixSeconds): number {
    return (this.d.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'dhw_outlet' AND ts_end > ?").get(now - DAY_SEC) as { n: number }).n;
  }

  /** One email per kind of trouble while the outlet stays off; a failed command is tried again at the next reading. */
  private async trouble(kind: 'failed' | 'fault' | 'limit'): Promise<GuardResult> {
    if (this.told === kind) return kind;
    this.told = kind;
    this.d.log('error', 'water heater outlet off', { why: kind, offSince: this.offSince });
    const why = {
      failed: 'Il Pi ha provato a riaccenderla ma la ciabatta non ha eseguito il comando. Continua a provare ogni minuto.',
      fault: 'La ciabatta segnala un guasto o un sovraccarico, quindi il Pi non la riaccende. Controlla che cosa è collegato prima di riaccenderla dalla sua app.',
      limit: `Il Pi l'ha già riaccesa ${MAX_PER_DAY} volte nelle ultime 24 ore, quindi si ferma: qualcosa continua a spegnerla. Controlla le automazioni della ciabatta e riaccendila dalla sua app.`,
    }[kind];
    await this.d.notifier.send('bollitore: la presa è spenta', `La presa del bollitore è spenta dalle ${formatTime(this.offSince!)}: l'acqua non si scalda.\n${why}`);
    return kind;
  }
}
