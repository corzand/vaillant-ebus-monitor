import { it } from 'node:test';
import assert from 'node:assert/strict';
import { HueMotion } from '../../src/hue/motion.ts';
import { silentLogger } from '../../src/log.ts';
import { FakeHue } from '../support/fake-hue.ts';

const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(condition());
};

it('hears the motion of the sensor from the bridge\'s event stream', async () => {
  const hue = new FakeHue();
  const httpPort = await hue.start();
  let seen = 0;
  const motion = new HueMotion({ host: '127.0.0.1', httpPort, key: hue.key }, () => seen++, silentLogger);
  try {
    motion.start();
    await until(() => motion.isStreaming());
    hue.motion();
    await until(() => seen === 1);
    hue.motion(false);
    hue.motion();
    await until(() => seen === 2);
    assert.deepEqual(hue.requests, ['GET /clip/v2/resource/device', 'GET /eventstream/clip/v2']);
  } finally {
    motion.stop();
    await hue.stop();
  }
});
