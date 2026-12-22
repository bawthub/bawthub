import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { ToolWastePanel, botExposure, rankBots, toolLabel, type ToolWasteBot } from "./ToolWastePanel";

const window = new Window({ url: "http://localhost/tools/settings/quotas" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const bot = (over: Partial<ToolWasteBot> = {}): ToolWasteBot => ({
  bot_id: "bot-a", calls: 4, verified_tokens: 12000, unverified_tokens: 0, calls_without_tokens: 0,
  calls_without_hash: 0, worker_calls: 0, worker_verified_tokens: 0, refetch_candidates: 1,
  refetch_candidate_tokens: 3000, exposure_tokens: 48000, exposure_unknown_calls: 0, ...over,
});
const row = { tool_name: "read_file", bot_id: "bot-a", calls: 12, ranked_calls: 12, hash_coverage: 1,
  verified_tokens: 12000, exposure_tokens: 48000, refetch_candidates: 1, p95_verified_tokens: 9000,
  classes: ["oversized"], owner: "tool coder (payload trim)", low_sample: false };

async function render(respond: (url: string) => Response) {
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => { const url = String(input);
    if (url.includes("/usage/tool-waste")) { urls.push(url); return respond(url); }
    return Response.json({ data: [] }); }) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={client}><ToolWastePanel days={7} /></QueryClientProvider>));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return { host, urls, done: () => { act(() => root.unmount()); client.clear(); host.remove(); globalThis.fetch = original; } };
}

const click = (scope: ParentNode, match: (b: HTMLButtonElement) => boolean) => {
  const found = [...scope.querySelectorAll("button")].find(match);
  assert.ok(found, "Missing button");
  return act(async () => found.click());
};

test("exposure is unknown only when no call was linked, and unknown never ranks among zeros", () => {
  assert.equal(botExposure(bot({ exposure_unknown_calls: 4, exposure_tokens: 0 })), null);
  assert.equal(botExposure(bot({ exposure_unknown_calls: 1 })), 48000);
  assert.deepEqual(rankBots([bot({ bot_id: "unknown", exposure_unknown_calls: 4 }), bot({ bot_id: "zero", exposure_tokens: 0 }), bot({ bot_id: "top" })], "carried")
    .map((b) => b.bot_id), ["top", "zero", "unknown"]);
});

test("tool names drop the server prefix", () => {
  assert.equal(toolLabel("mcp__sample__read_file"), "read_file");
  assert.equal(toolLabel("Bash"), "Bash");
});

test("ranks bots and tools, keeps low-sample rows behind Show all, and opens coverage and owner", async () => {
  const v = await render(() => Response.json({ days: 7, bots: [bot(), bot({ bot_id: "bot-b", exposure_unknown_calls: 4 })],
    ranked: [row], low_sample: [{ ...row, tool_name: "list_dir", calls: 2, classes: [], owner: null, low_sample: true }] }));
  try {
    assert.ok(v.urls[0].endsWith("/v1/usage/tool-waste?days=7"));
    assert.match(v.host.textContent ?? "", /Unknown/);
    assert.match(v.host.textContent ?? "", /1 low sample/);
    assert.doesNotMatch(v.host.textContent ?? "", /list_dir/);
    await click(v.host, (b) => /Show all 2 rows/.test(b.textContent ?? ""));
    assert.match(v.host.textContent ?? "", /list_dir/);

    await click(v.host, (b) => !!b.getAttribute("aria-label")?.startsWith("read_file"));
    const tool = document.querySelector('[role="dialog"]')?.textContent ?? "";
    assert.match(tool, /oversized/);
    assert.match(tool, /tool coder \(payload trim\)/);
    assert.match(tool, /100%/);
    assert.match(tool, /not an amount billed/);
    await click(document, (b) => b.getAttribute("aria-label") === "Close");

    await click(v.host, (b) => b.getAttribute("aria-label") === "About Tool waste by bot");
    assert.match(document.querySelector('[role="dialog"]')?.textContent ?? "", /assumes cache reads/);
    await click(document, (b) => b.getAttribute("aria-label") === "Close");

    await click(v.host, (b) => !!b.getAttribute("aria-label")?.startsWith("bot-b"));
    assert.match(document.querySelector('[role="dialog"]')?.textContent ?? "", /Calls without carried-forward dataAll/);
  } finally { v.done(); }
});

test("a 503 shows the unavailable message", async () => {
  const v = await render(() => Response.json({ detail: "x" }, { status: 503 }));
  try {
    assert.match(v.host.querySelector('[role="alert"]')?.textContent ?? "", /Tool waste report unavailable/);
  } finally { v.done(); }
});

test("an empty window says so", async () => {
  const v = await render(() => Response.json({ days: 7, bots: [], ranked: [], low_sample: [] }));
  try { assert.match(v.host.textContent ?? "", /No tool calls in this range/); } finally { v.done(); }
});
