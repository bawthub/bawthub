import assert from "node:assert/strict";
import test from "node:test";

import { orphanedStreamKeys, reconcileHydratedActiveBots } from "./reconcileHydratedActiveBots";

test("authoritative idle state clears a hydrated bot after a missed completion", () => {
  const current = new Set(["al"]);

  const result = reconcileHydratedActiveBots(current, new Set(), new Set(), {});

  assert.deepEqual([...result], []);
});

test("server-active bots remain represented exactly once", () => {
  const serverActive = new Set(["hydrated", "http", "sse"]);

  const result = reconcileHydratedActiveBots(
    new Set(["stale"]),
    serverActive,
    new Set(["http"]),
    { sse: ["turn-1"] },
  );

  assert.deepEqual([...result], ["hydrated"]);
});

test("an unchanged hydrated set preserves identity", () => {
  const current = new Set(["al"]);

  const result = reconcileHydratedActiveBots(current, new Set(["al"]), new Set(), {});

  assert.equal(result, current);
});

test("a local stream left streaming after its turn ended is orphaned on resync (TASK-2481)", () => {
  // A sleeping phone dropped the response socket: the reader never errors and
  // no terminal event matched, so the stream stays "streaming" for hours.
  const streams = {
    stuck: { botId: "sample-bot", status: "streaming", startedAt: 1_000 },
    busy: { botId: "other-bot", status: "streaming", startedAt: 1_000 },
    admitting: { botId: "sample-bot", status: "admitting", startedAt: 1_000 },
    fresh: { botId: "sample-bot", status: "streaming", startedAt: 5_000 },
    done: { botId: "sample-bot", status: "complete", startedAt: 1_000 },
  };

  const keys = orphanedStreamKeys(streams, new Set(["other-bot"]), 4_000);

  assert.deepEqual(keys, ["stuck"]);
});
