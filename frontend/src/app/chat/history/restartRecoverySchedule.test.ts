import assert from "node:assert/strict";
import { test } from "node:test";
import { createRestartRecoverySchedule, RESTART_RECOVERY_DELAYS_MS } from "./restartRecoverySchedule";

test("reconnect recovery retries after a missed continuation without duplicate schedules", async () => {
  const callbacks: Array<{ delay: number; fire: () => void; cancelled: boolean }> = [];
  let runs = 0;
  const recovery = createRestartRecoverySchedule({
    reconcile: async () => { runs++; },
    scheduleTimer: (fire, delay) => {
      const timer = { fire, delay, cancelled: false };
      callbacks.push(timer);
      return timer as unknown as ReturnType<typeof setTimeout>;
    },
    cancelTimer: (timer) => {
      (timer as unknown as typeof callbacks[number]).cancelled = true;
    },
  });
  recovery.schedule();
  recovery.schedule(); // reconnect and approval racing must not double the requests
  assert.deepEqual(callbacks.map((c) => c.delay), [...RESTART_RECOVERY_DELAYS_MS]);
  callbacks[0].fire();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs, 1);
  callbacks[1].fire();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs, 2); // server-owned continuation arrived after SSE hello
  recovery.dispose();
  assert.ok(callbacks.every((c) => c.cancelled));
  callbacks[2].fire();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs, 2);
});

test("recovery never overlaps slow history fetches", async () => {
  const callbacks: Array<() => void> = [];
  let runs = 0;
  let finish!: () => void;
  const recovery = createRestartRecoverySchedule({
    reconcile: () => {
      runs++;
      return new Promise<void>((resolve) => { finish = resolve; });
    },
    scheduleTimer: (fire) => {
      callbacks.push(fire);
      return callbacks.length as unknown as ReturnType<typeof setTimeout>;
    },
    cancelTimer: () => {},
  });
  recovery.schedule();
  callbacks[0]();
  await new Promise((resolve) => setImmediate(resolve));
  callbacks[1]();
  assert.equal(runs, 1);
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  callbacks[2]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs, 2);
  finish();
  recovery.dispose();
});
