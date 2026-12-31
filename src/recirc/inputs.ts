import type { UnixSeconds } from '../analytics/types.ts';
import type { HueConfig } from '../hue/bridge.ts';
import { HueMotion } from '../hue/motion.ts';
import type { Logger } from '../log.ts';
import { MqttSubscriber } from '../mqtt/subscriber.ts';
import type { Db } from '../store/db.ts';
import { probeTemperature, storeMotion, storePipeTemp } from './store.ts';

/**
 * What the recirculation needs to know, read and stored: the probe on the hot pipe (Zigbee2MQTT on
 * MQTT, subscribe only) and motion in the bathroom (Hue bridge). Read only; `onReading` and
 * `onMotion` let the controller follow along.
 */

export interface RecircInputsConfig {
  mqttUrl: string;
  /** Zigbee2MQTT topic of the pipe probe, e.g. zigbee2mqtt/<name>. */
  probeTopic: string;
  /** Unset = motion is not read. */
  hue?: HueConfig;
}

export class RecircInputs {
  private readonly mqtt: MqttSubscriber;
  private readonly hue: HueMotion | null;
  private last: { ts: UnixSeconds; temp: number } | null = null;
  private lastMotion: UnixSeconds | null = null;
  onReading: (ts: UnixSeconds, temp: number) => void = () => {};
  onMotion: (ts: UnixSeconds) => void = () => {};

  constructor(db: Db, config: RecircInputsConfig, log: Logger, now: () => UnixSeconds = () => Math.floor(Date.now() / 1000)) {
    this.mqtt = new MqttSubscriber(
      config.mqttUrl,
      [config.probeTopic],
      (m) => {
        if (m.topic !== config.probeTopic) return;
        const temp = probeTemperature(m.payload);
        if (temp === null) return;
        const ts = now();
        storePipeTemp(db, ts, temp);
        this.last = { ts, temp };
        this.onReading(ts, temp);
      },
      log,
    );
    this.hue = config.hue
      ? new HueMotion(
          config.hue,
          () => {
            const ts = now();
            storeMotion(db, ts);
            this.lastMotion = ts;
            this.onMotion(ts);
          },
          log,
        )
      : null;
  }

  start(): void {
    this.mqtt.start();
    this.hue?.start();
  }

  stop(): void {
    this.mqtt.stop();
    this.hue?.stop();
  }

  status() {
    return {
      probe: { connected: this.mqtt.isConnected(), lastTs: this.last?.ts ?? null, lastTemp: this.last?.temp ?? null },
      motion: this.hue ? { streaming: this.hue.isStreaming(), lastTs: this.lastMotion } : null,
    };
  }
}
