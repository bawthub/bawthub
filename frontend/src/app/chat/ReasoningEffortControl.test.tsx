import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { BotProfileDetail } from "@/app/tools/api";
import { effortOptions } from "@/lib/reasoningEffort";

let admin = true;
let bot: { agent_backend: string | null; endpoint_id: number | null };
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot }) } });
mock.module("@/lib/useIsAdmin", { namedExports: { useIsAdmin: () => admin } });

const loaded = Promise.all([import("./ReasoningEffortControl"), import("@/app/models/useModelEndpoints"), import("@/app/models/endpointOptions")]);

/** What the menu shows: the picked level's label, or null when the row is hidden. */
async function row(agentBackend: string | null, efforts: string[] | null | undefined, saved?: string, endpointId: number | null = 7) {
  const [{ default: Control }, { modelEndpointsQueryKey }, { endpointScopeFor }] = await loaded;
  bot = { agent_backend: agentBackend, endpoint_id: endpointId };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(modelEndpointsQueryKey(endpointScopeFor(agentBackend)), [
    { id: 6, reasoning_efforts: ["none", "max"] }, { id: 7, reasoning_efforts: efforts },
  ]);
  client.setQueryData(["bot-profile", "reasoning-effort", "sample"], { agent_backend_config: { effort: saved } });
  const html = renderToStaticMarkup(<QueryClientProvider client={client}><Control botSlug="sample" /></QueryClientProvider>);
  return html ? html.replace(/<[^>]*>/g, "").replace("Effort", "").trim() : null;
}

test("a chat bot gets the row, and a level its model lacks shows as Default", async () => {
  const deepseek = ["none", "low", "high", "max"];
  assert.equal(await row(null, deepseek), "Default");
  assert.equal(await row("default", deepseek, "none"), "Off");
  assert.equal(await row(null, deepseek, "medium"), "Default");
  assert.deepEqual(effortOptions(deepseek).map((option) => option.label), ["Default", "Off", "Low", "High", "Max"]);
});

test("the row is hidden when there is nothing to choose", async () => {
  assert.equal(await row(null, []), null);
  assert.equal(await row(null, undefined), null, "an older server names no levels");
  assert.equal(await row(null, ["low"], undefined, null), null, "no model picked");
  assert.equal(await row("claude-code", []), null);
  assert.equal(await row("codex", ["low"]), null);
});

test("a Claude Code bot keeps its row, with the standard levels when the model's aren't known", async () => {
  assert.equal(await row("claude-code", undefined, "xhigh"), "XHigh");
  assert.equal(await row("claude-code", ["low", "high"], "xhigh"), "Default");
});

test("someone who isn't an admin gets no row", async () => {
  admin = false;
  try {
    assert.equal(await row(null, ["low"]), null);
    assert.equal(await row("claude-code", ["low"]), null);
  } finally { admin = true; }
});

test("effort save builds config from a fresh profile, not the stale cache", async () => {
  const [{ buildNextEffortConfig }] = await loaded;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } });
  client.setQueryData(["bot-profile", "reasoning-effort", "vex"], {
    agent_backend_config: { model: "old" },
  } as unknown as BotProfileDetail);
  const next = await buildNextEffortConfig(client, "vex", "high", async () =>
    ({ agent_backend_config: { model: "edited-elsewhere", effort: "low" } } as unknown as BotProfileDetail));
  assert.deepEqual(next, { model: "edited-elsewhere", effort: "high" });
});
