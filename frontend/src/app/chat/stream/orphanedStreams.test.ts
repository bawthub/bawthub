import assert from "node:assert/strict";
import test from "node:test";

import { orphanedStreamKeys } from "./orphanedStreams";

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
