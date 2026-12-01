import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_UPTIME_SECONDS, crashRestartHook } from "./devCrashRestart";

function hookWith(overrides: { restartFile?: string; nodeEnv?: string; uptime?: number }) {
  const writes: string[] = [];
  const hook = crashRestartHook({
    restartFile: "restartFile" in overrides ? overrides.restartFile : "dev-server-restart.flag",
    nodeEnv: overrides.nodeEnv ?? "development",
    uptimeSeconds: () => overrides.uptime ?? 60,
    write: (file) => writes.push(file),
  });
  return { hook, writes };
}

test("an abnormal exit after startup asks tsx watch to restart", () => {
  const { hook, writes } = hookWith({});
  hook?.(1);
  assert.deepEqual(writes, ["dev-server-restart.flag"]);
});

test("a clean exit or a signal exit, such as tsx restarting the server, writes nothing", () => {
  const { hook, writes } = hookWith({});
  hook?.(0);
  hook?.(143);
  hook?.(130);
  assert.deepEqual(writes, []);
});

test("a crash during startup waits for a file change instead of looping", () => {
  const { hook, writes } = hookWith({ uptime: MIN_UPTIME_SECONDS - 1 });
  hook?.(1);
  assert.deepEqual(writes, []);
});

test("self-restart is off in production and without a restart file", () => {
  assert.equal(hookWith({ nodeEnv: "production" }).hook, null);
  assert.equal(hookWith({ restartFile: undefined }).hook, null);
});
