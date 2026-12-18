import { connect, type Socket } from 'node:net';
import type { Logger } from '../log.ts';

/**
 * A minimal MQTT 3.1.1 client that only SUBSCRIBES (QoS 0): connect, subscribe, receive, ping.
 * There is deliberately no way to publish: the app must never send anything on MQTT (ebusd takes
 * commands on its `.../set` topics). No dependency.
 */

const KEEPALIVE_SEC = 60;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 60_000;

const CONNECT = 0x10;
const CONNACK = 0x20;
const PUBLISH = 0x30;
const SUBSCRIBE = 0x82;
const SUBACK = 0x90;
const PINGREQ = 0xc0;
const PINGRESP = 0xd0;

export interface MqttMessage {
  topic: string;
  payload: Buffer;
}

export function encodeLength(n: number): Buffer {
  const out: number[] = [];
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return Buffer.from(out);
}

const str = (s: string) => {
  const b = Buffer.from(s, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(b.length);
  return Buffer.concat([len, b]);
};

const packet = (type: number, body: Buffer) => Buffer.concat([Buffer.from([type]), encodeLength(body.length), body]);

export function connectPacket(clientId: string): Buffer {
  const keepalive = Buffer.alloc(2);
  keepalive.writeUInt16BE(KEEPALIVE_SEC);
  // Protocol "MQTT" level 4 (3.1.1), clean session, no will, no login.
  return packet(CONNECT, Buffer.concat([str('MQTT'), Buffer.from([4, 0x02]), keepalive, str(clientId)]));
}

export function subscribePacket(id: number, topics: readonly string[]): Buffer {
  const pid = Buffer.alloc(2);
  pid.writeUInt16BE(id);
  return packet(SUBSCRIBE, Buffer.concat([pid, ...topics.map((t) => Buffer.concat([str(t), Buffer.from([0])]))]));
}

/** Complete packets in `buffer` and the bytes of an incomplete last one. */
export function decodePackets(buffer: Buffer): { packets: { type: number; body: Buffer }[]; rest: Buffer } {
  const packets: { type: number; body: Buffer }[] = [];
  let pos = 0;
  for (;;) {
    if (buffer.length - pos < 2) break;
    let length = 0;
    let mult = 1;
    let i = pos + 1;
    let complete = false;
    for (let k = 0; k < 4 && i < buffer.length; k++, i++) {
      length += (buffer[i]! & 0x7f) * mult;
      mult *= 128;
      if ((buffer[i]! & 0x80) === 0) {
        complete = true;
        i++;
        break;
      }
    }
    if (!complete || buffer.length - i < length) break;
    packets.push({ type: buffer[pos]!, body: buffer.subarray(i, i + length) });
    pos = i + length;
  }
  return { packets, rest: buffer.subarray(pos) };
}

/** Topic and payload of a PUBLISH body (QoS 0 has no packet id; a higher QoS one is skipped over). */
export function readPublish(flags: number, body: Buffer): MqttMessage {
  const topicLength = body.readUInt16BE(0);
  const topic = body.subarray(2, 2 + topicLength).toString('utf8');
  const qos = (flags >> 1) & 0x03;
  return { topic, payload: body.subarray(2 + topicLength + (qos > 0 ? 2 : 0)) };
}

export class MqttSubscriber {
  private readonly host: string;
  private readonly port: number;
  private readonly topics: readonly string[];
  private readonly onMessage: (m: MqttMessage) => void;
  private readonly log: Logger;
  private socket: Socket | null = null;
  private ping: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;
  private delay = RETRY_MIN_MS;
  private stopped = false;
  private connected = false;

  constructor(url: string, topics: readonly string[], onMessage: (m: MqttMessage) => void, log: Logger) {
    const u = new URL(url);
    if (u.protocol !== 'mqtt:') throw new Error(`MQTT: only mqtt:// URLs, got ${url}`);
    this.host = u.hostname;
    this.port = Number(u.port || 1883);
    this.topics = topics;
    this.onMessage = onMessage;
    this.log = log;
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.close();
  }

  /** Subscribed and receiving. */
  isConnected(): boolean {
    return this.connected;
  }

  private open(): void {
    const socket = connect({ host: this.host, port: this.port });
    this.socket = socket;
    let buffer: Buffer = Buffer.alloc(0);
    socket.on('connect', () => socket.write(connectPacket(`pdc-monitor-${process.pid}-${Date.now() % 100000}`)));
    socket.on('data', (chunk: Buffer) => {
      const { packets, rest } = decodePackets(Buffer.concat([buffer, chunk]));
      buffer = rest;
      for (const p of packets) this.handle(p.type, p.body);
    });
    socket.on('error', (err) => this.log('warn', 'mqtt connection failed', { host: this.host, error: err.message }));
    socket.on('close', () => {
      const was = this.connected;
      this.close();
      if (this.stopped) return;
      if (was) this.log('warn', 'mqtt connection lost', { host: this.host });
      this.retry = setTimeout(() => this.open(), this.delay);
      this.delay = Math.min(this.delay * 2, RETRY_MAX_MS);
    });
  }

  private handle(type: number, body: Buffer): void {
    const kind = type & 0xf0;
    if (kind === CONNACK) {
      if (body[1] !== 0) {
        this.log('warn', 'mqtt connection refused', { code: body[1] });
        this.socket?.destroy();
        return;
      }
      this.socket?.write(subscribePacket(1, this.topics));
      this.ping = setInterval(() => this.socket?.write(Buffer.from([PINGREQ, 0])), (KEEPALIVE_SEC / 2) * 1000);
    } else if (kind === SUBACK) {
      this.connected = true;
      this.delay = RETRY_MIN_MS;
      this.log('info', 'mqtt subscribed', { topics: this.topics.join(',') });
    } else if (kind === (PUBLISH & 0xf0)) {
      try {
        this.onMessage(readPublish(type & 0x0f, body));
      } catch (err) {
        this.log('warn', 'mqtt message not handled', { error: (err as Error).message });
      }
    }
    // PINGRESP and anything else: nothing to do for a QoS 0 subscriber.
    void PINGRESP;
  }

  private close(): void {
    this.connected = false;
    if (this.ping) clearInterval(this.ping);
    this.ping = null;
    this.socket?.destroy();
    this.socket = null;
  }
}
