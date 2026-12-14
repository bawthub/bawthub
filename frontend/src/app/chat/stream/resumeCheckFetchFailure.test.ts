import assert from "node:assert/strict";
import test from "node:test";
import { fetchResumeTurnsOrSettle } from "./useChatStreamSync";

test("resume check settles (clears spinner, surfaces held error) when the turn-logs fetch fails", async () => {
  for (const fetchTurns of [
    async () => null,
    async () => new Response("err", { status: 502 }),
    async () => { throw new Error("network"); },
  ]) {
    let settled = 0;
    const res = await fetchResumeTurnsOrSettle(fetchTurns, () => { settled += 1; });
    assert.equal(res, null);
    assert.equal(settled, 1);
  }
  let settled = 0;
  const ok = await fetchResumeTurnsOrSettle(async () => new Response("{}"), () => { settled += 1; });
  assert.ok(ok?.ok);
  assert.equal(settled, 0, "an OK fetch defers to the pending-turn check");
});

test("TASK-3179: only a clean, replied stream skips the turn-logs check", async () => {
  const { streamsFinishedCleanly } = await import("./useChatStreamSync");
  const clean = { status: "idle", content: "ok", error: null, warnings: [] as string[], protocolComplete: true };
  assert.equal(streamsFinishedCleanly([clean]), true);
  assert.equal(streamsFinishedCleanly([]), false);
  assert.equal(streamsFinishedCleanly([{ ...clean, status: "error", error: "502" }]), false);
  assert.equal(streamsFinishedCleanly([{ ...clean, warnings: ["stream_interrupted"] }]), false);
  assert.equal(streamsFinishedCleanly([{ ...clean, content: "" }]), false);
  assert.equal(streamsFinishedCleanly([clean, { ...clean, status: "streaming" }]), false);
  // A bare EOF (proxy drop mid-turn) still checks turn logs.
  assert.equal(streamsFinishedCleanly([{ ...clean, protocolComplete: false }]), false);
});

test("TASK-3179: a clean stream settles on turn_complete and falls back to the terminal row without it", async () => {
  const { awaitStreamTurnsComplete, streamTurnsStillActive } = await import("./useChatStreamSync");
  const { useChatStore } = await import("../useChatStore");
  const store = useChatStore.getState();
  store.addActiveTurn("bot-s", "turn-mine");
  store.setTurnMessageMapping("bot-s", "turn-mine", "um-1");
  store.addActiveTurn("bot-s", "turn-other");
  store.setTurnMessageMapping("bot-s", "turn-other", "um-9");
  try {
    assert.deepEqual(streamTurnsStillActive("bot-s", new Set(["um-1"])), ["turn-mine"],
      "another delivery's turn is not this stream's");
    assert.equal(await awaitStreamTurnsComplete("bot-x", new Set(["um-x"]), 20), false,
      "turn_start missed, nothing tracked: no evidence, so the turn-logs read still runs");
    const settled = awaitStreamTurnsComplete("bot-s", new Set(["um-1"]), 1_000);
    useChatStore.getState().recordTurnCompletion({ turnId: "turn-mine", botId: "bot-s", userId: "user", status: "completed", ts: 1 });
    useChatStore.getState().removeActiveTurn("bot-s", "turn-mine");
    assert.equal(await settled, true, "turn_complete for this stream's turn: no turn-logs read");
    store.addActiveTurn("bot-s", "turn-lost");
    store.setTurnMessageMapping("bot-s", "turn-lost", "um-2");
    assert.equal(await awaitStreamTurnsComplete("bot-s", new Set(["um-2"]), 20), false,
      "an expired terminal publication falls back to the turn-logs read");
  } finally {
    useChatStore.getState().clearTurnCompletion("bot-s", "turn-mine");
    for (const turn of ["turn-mine", "turn-other", "turn-lost"]) {
      useChatStore.getState().removeActiveTurn("bot-s", turn);
      useChatStore.getState().clearTurnMessageMapping("bot-s", turn);
    }
  }
});
