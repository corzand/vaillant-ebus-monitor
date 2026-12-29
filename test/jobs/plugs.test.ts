import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Jobs, type JobDeps } from '../../src/jobs/runner.ts';

describe('Jobs.plugs', () => {
  const build = (calls: string[], alertFails = false) =>
    new Jobs({
      timeKeeper: { stamp: () => null, toUnix: () => 1_798_552_800 },
      log: (level: string, message: string) => void (level === 'error' && calls.push(message)),
      plugs: [{ tick: async () => void calls.push('read') }],
      recircAlert: {
        check: async () => {
          calls.push('alert');
          if (alertFails) throw new Error('mail');
        },
      },
      outletGuard: { check: async () => void calls.push('guard') },
    } as unknown as JobDeps);

  it('checks the pump left on and the water heater\'s outlet after each round of readings', async () => {
    const calls: string[] = [];
    await build(calls).plugs();
    assert.deepEqual(calls, ['read', 'alert', 'guard']);
  });

  it('checks the outlet even when the other check fails', async () => {
    const calls: string[] = [];
    await build(calls, true).plugs();
    assert.deepEqual(calls, ['read', 'alert', 'recirculation alert failed', 'guard']);
  });
});
