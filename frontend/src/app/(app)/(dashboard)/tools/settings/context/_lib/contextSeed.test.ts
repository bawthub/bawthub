// TASK-2227: a failed /new seed load is surfaced, not swallowed into an empty view.

import assert from "node:assert/strict";
import test from "node:test";
import type { ContextSeedResponse } from "@/app/tools/api";
import { loadContextSeed } from "./contextSeed";

test("returns the seed when it loads", async () => {
  const seed = { messages: [] } as unknown as ContextSeedResponse;
  assert.deepEqual(await loadContextSeed(async () => seed), { seed, seedError: null });
});

test("keeps the failure message when the seed request fails", async () => {
  assert.deepEqual(await loadContextSeed(async () => { throw new Error("502 Bad Gateway"); }), { seed: null, seedError: "502 Bad Gateway" });
});
