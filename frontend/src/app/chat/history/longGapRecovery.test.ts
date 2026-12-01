import { strict as assert } from "node:assert";
import { test } from "node:test";
import { HISTORY_RECONCILE_GAP_MS, recoveryBotIds, resumeGapMs } from "./longGapRecovery";

test("short disconnects do not cross the history rebase threshold", () => {
  assert.equal(resumeGapMs(0, 1_000, 1_000 + HISTORY_RECONCILE_GAP_MS - 1) >= HISTORY_RECONCILE_GAP_MS, false);
  assert.equal(resumeGapMs(0, 1_000, 1_000 + HISTORY_RECONCILE_GAP_MS) >= HISTORY_RECONCILE_GAP_MS, true);
  assert.equal(resumeGapMs(0, null, 100_000), 0); // first connect is not a reconnect
});

test("suspended mobile tab counts time hidden even if the socket kept heartbeating", () => {
  assert.equal(resumeGapMs(45_000, null, 100_000), 45_000);
  assert.equal(resumeGapMs(45_000, 90_000, 100_000), 45_000);
});

test("reconcile running and displayed bots without sweeping the catalog", () => {
  assert.deepEqual(recoveryBotIds(["snark", "codex"], ["codex", "nova"], ["snark", "gavel"]),
    ["snark", "codex", "nova", "gavel"]);
  assert.deepEqual(recoveryBotIds([], [], []), []);
});
