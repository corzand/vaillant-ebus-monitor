import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { silentLogger } from "../../src/log.ts";
import {
  decodePackets,
  encodeLength,
  MqttSubscriber,
  readPublish,
} from "../../src/mqtt/subscriber.ts";
import { RecircInputs } from "../../src/recirc/inputs.ts";
import { pipeTemps } from "../../src/recirc/store.ts";
import { openDb } from "../../src/store/db.ts";

/** A broker that accepts one subscriber and records the type of every packet the client sends. */
class FakeBroker {
  readonly received: number[] = [];
  readonly topics: string[] = [];
  private server: Server | null = null;
  private client: Socket | null = null;
  private subscribed: () => void = () => {};
  readonly ready = new Promise<void>((resolve) => (this.subscribed = resolve));

  async start(): Promise<number> {
    this.server = createServer((socket) => {
      this.client = socket;
      let buffer: Buffer = Buffer.alloc(0);
      socket.on("error", () => {});
      socket.on("data", (chunk: Buffer) => {
        const { packets, rest } = decodePackets(Buffer.concat([buffer, chunk]));
        buffer = rest;
        for (const p of packets) {
          this.received.push(p.type & 0xf0);
          if ((p.type & 0xf0) === 0x10)
            socket.write(Buffer.from([0x20, 2, 0, 0]));
          if ((p.type & 0xf0) === 0x80) {
            const len = p.body.readUInt16BE(2);
            this.topics.push(p.body.subarray(4, 4 + len).toString());
            socket.write(Buffer.from([0x90, 3, p.body[0]!, p.body[1]!, 0]));
            this.subscribed();
          }
          if ((p.type & 0xf0) === 0xc0) socket.write(Buffer.from([0xd0, 0]));
        }
      });
    });
    await new Promise<void>((resolve) =>
      this.server!.listen(0, "127.0.0.1", resolve),
    );
    return (this.server.address() as AddressInfo).port;
  }

  publish(topic: string, payload: string): void {
    const t = Buffer.from(topic);
    const len = Buffer.alloc(2);
    len.writeUInt16BE(t.length);
    const body = Buffer.concat([len, t, Buffer.from(payload)]);
    this.client!.write(
      Buffer.concat([Buffer.from([0x30]), encodeLength(body.length), body]),
    );
  }

  async stop(): Promise<void> {
    this.client?.destroy();
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
  }
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.ok(cond(), "condition not met in time");
};

describe("MQTT subscriber", () => {
  it("encodes and decodes the remaining length, also across chunks", () => {
    assert.deepEqual([...encodeLength(0)], [0]);
    assert.deepEqual([...encodeLength(127)], [127]);
    assert.deepEqual([...encodeLength(128)], [0x80, 1]);
    assert.deepEqual([...encodeLength(16_383)], [0xff, 0x7f]);
    const whole = Buffer.concat([
      Buffer.from([0x30]),
      encodeLength(200),
      Buffer.alloc(200, 1),
    ]);
    assert.equal(decodePackets(whole.subarray(0, 100)).packets.length, 0);
    const done = decodePackets(whole);
    assert.equal(done.packets.length, 1);
    assert.equal(done.packets[0]!.body.length, 200);
    assert.equal(done.rest.length, 0);
  });

  it("reads topic and payload, with and without a packet id", () => {
    const body = Buffer.concat([
      Buffer.from([0, 3]),
      Buffer.from("a/b"),
      Buffer.from('{"x":1}'),
    ]);
    assert.deepEqual(readPublish(0, body), {
      topic: "a/b",
      payload: Buffer.from('{"x":1}'),
    });
    const qos1 = Buffer.concat([
      Buffer.from([0, 3]),
      Buffer.from("a/b"),
      Buffer.from([0, 7]),
      Buffer.from("hi"),
    ]);
    assert.equal(readPublish(0x02, qos1).payload.toString(), "hi");
  });

  describe("against a broker", () => {
    const broker = new FakeBroker();
    let port = 0;
    before(async () => (port = await broker.start()));
    after(() => broker.stop());

    it("subscribes, receives the probe, stores it, and never sends a message", async () => {
      const db = openDb(join(mkdtempSync(join(tmpdir(), "pdc-mqtt-")), "m.db"));
      let t = 1_797_436_800;
      const inputs = new RecircInputs(
        db,
        { mqttUrl: `mqtt://127.0.0.1:${port}`, probeTopic: "zigbee2mqtt/pipe" },
        silentLogger,
        () => t,
      );
      const seen: number[] = [];
      inputs.onReading = (_ts, temp) => seen.push(temp);
      inputs.start();
      try {
        await broker.ready;
        broker.publish(
          "zigbee2mqtt/pipe",
          '{"battery":100,"temperature":31.4}',
        );
        await until(() => seen.length === 1);
        t += 5;
        broker.publish("zigbee2mqtt/pipe", '{"battery":100}');
        broker.publish("zigbee2mqtt/pipe", '{"temperature":31.6}');
        await until(() => seen.length === 2);
        assert.deepEqual(seen, [31.4, 31.6]);
        assert.deepEqual(pipeTemps(db, 0, t + 1), [
          { ts: 1_797_436_800, temp: 31.4 },
          { ts: t, temp: 31.6 },
        ]);
        assert.equal(inputs.status().probe.lastTemp, 31.6);
        assert.deepEqual(broker.topics, ["zigbee2mqtt/pipe"]);
        assert.ok(
          broker.received.every((type) => [0x10, 0x80, 0xc0].includes(type)),
          `client sent only CONNECT, SUBSCRIBE, PINGREQ: ${broker.received}`,
        );
      } finally {
        inputs.stop();
        db.close();
      }
    });
  });

  it("accepts only mqtt:// addresses", () => {
    assert.throws(
      () => new MqttSubscriber("http://broker", ["t"], () => {}, silentLogger),
      /mqtt:\/\//,
    );
  });
});
