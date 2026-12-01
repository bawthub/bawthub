import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";

import { buildNextEffortConfig } from "./ReasoningEffortControl";
import type { BotProfileDetail } from "@/app/tools/api";

test("effort save builds config from a fresh profile, not the stale cache", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } });
  client.setQueryData(["bot-profile", "reasoning-effort", "vex"], {
    agent_backend_config: { model: "old" },
  } as unknown as BotProfileDetail);
  const next = await buildNextEffortConfig(client, "vex", "high", async () =>
    ({ agent_backend_config: { model: "edited-elsewhere", effort: "low" } } as unknown as BotProfileDetail));
  assert.deepEqual(next, { model: "edited-elsewhere", effort: "high" });
});
