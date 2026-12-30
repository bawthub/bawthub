// TASK-4325: the backend settings the server withholds say so; they never pass for defaults.
import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React from "react";
import { blankBotDraft } from "../_lib/createDraft";

mock.module("@/app/models/useModelEndpoints", {
  namedExports: { useModelEndpoints: () => ({ data: [] }), useFallbackEndpoints: () => ({ data: [] }) },
});

const WITHHELD = "Only an admin can see this.";

for (const [backend, withheld] of [
  ["claude-code", ["Effort", "Max turns", "Prompt cache", "Subagent and background model", "Compact size", "Timeout"]],
  ["codex", ["Session key", "Compact size", "Timeout"]],
  ["default", []],
] as const) {
  test(`${backend}: only the withheld settings read as admin-only`, async () => {
    const { ConfigurationValues } = await import("./ConfigurationValues");
    const { host } = await mountTest(<ConfigurationValues form={{ ...blankBotDraft(), agent_backend: backend }} />);
    const kept = [...host.querySelectorAll("dl > div")]
      .filter((row) => row.querySelector("dd")!.textContent === WITHHELD)
      .map((row) => row.querySelector("dt")!.textContent);
    assert.deepEqual(kept, [...withheld]);
  });
}
