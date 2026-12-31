import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TurnStats } from "./TurnStats";
import { UsagePopover } from "./ContextPill";
import type { TokenUsage, TurnAccessPath } from "./messageTypes";
import { recordedTurnCost } from "./usage/turnCostSemantics";
import { parseTurnUsageEvent } from "./usage/turnUsageEvent";
import TimelineEntry from "../(app)/(dashboard)/tasks/_components/TimelineEntry";

const access = (mode: TurnAccessPath["billing_mode"]): TurnAccessPath => ({
  key: "fixture-route", vendor: "xai", protocol: "responses", billing_mode: mode,
});
const usage: TokenUsage = {
  input_tokens: 1000, cache_read_tokens: 200, cache_creation_tokens: 0,
  output_tokens: 100, context_window: 128000, total_cost_usd: 0.25,
  access_path: access("metered"), cost_kind: "billed",
};

function render(u: TokenUsage, timeline = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  try {
    return renderToStaticMarkup(<MemoryRouter><QueryClientProvider client={client}>
      {timeline ? <TimelineEntry
        entry={{
          id: "fixture-turn", kind: "turn", botId: "fixture", botName: "Fixture",
          botSlug: "fixture", timestamp: 0, isStreaming: false, needsAction: false,
          tokenUsage: u, model: "example@fixture-route", userPrompt: "Fixture prompt",
          turnStatus: "ok",
        }}
        colorMap={{}} now={0} userId="fixture-user" onAdvance={() => {}}
      /> : <>
        <TurnStats usage={u} model="example@fixture-route" selectedBot="fixture" durationLabel="" />
        <UsagePopover usage={u} selectedBot="fixture" model="example@fixture-route" className="" />
      </>}
    </QueryClientProvider></MemoryRouter>);
  } finally { client.clear(); }
}

for (const timeline of [false, true]) {
  test(`${timeline ? "timeline" : "chat"} suppresses subscription/unknown and explicit non-billed dollars`, () => {
    for (const mode of ["subscription", "unknown"] as const) {
      assert.doesNotMatch(render({ ...usage, access_path: access(mode) }, timeline), /\$0\.25/);
    }
    for (const kind of ["notional", "none", "unknown"] as const) {
      assert.doesNotMatch(render({ ...usage, cost_kind: kind }, timeline), /\$0\.25/);
    }
  });
  test(`${timeline ? "timeline" : "chat"} distinguishes recorded dollars from rate-derived estimates`, () => {
    const recorded = render(usage, timeline);
    assert.match(recorded, /\$0\.25|\$0\.2500/);
    assert.match(recorded, /Recorded (turn )?cost/);
    assert.doesNotMatch(recorded, /Cost reported by provider/);
    const estimated = render({ ...usage, cost_source: "catalog_pricing" }, timeline);
    assert.match(estimated, /Estimated (cost|from model pricing)/);
  });
  test(`${timeline ? "timeline" : "chat"} shows what a turn was charged on both accounts, and only charges`, () => {
    const from = (mode: TurnAccessPath["billing_mode"]) => ({ at_ms: 1, to: {},
      from: { access_path: access(mode), total_cost_usd: 0.5, cost_kind: mode === "metered" ? "billed" : "notional" } as const });
    assert.match(render({ ...usage, route_switch: from("metered") }, timeline), /\$0\.75/);
    assert.match(render({ ...usage, route_switch: from("subscription") }, timeline), /\$0\.25/);
    const free = { ...usage, access_path: access("subscription"), cost_kind: "notional" } as const;
    assert.match(render({ ...free, route_switch: from("metered") }, timeline), /\$0\.50/);
    // The rest was charged at an unknown price, so there is no total.
    assert.doesNotMatch(render({ ...usage, total_cost_usd: null, route_switch: from("metered") }, timeline), /\$0\.50/);
  });
  test(`${timeline ? "timeline" : "chat"} shows no total when the first account's charge is unknown`, () => {
    const paid = { access_path: access("metered") };
    const unpriced = { ...paid, total_cost_usd: null, cost_kind: "unknown", turn_request_totals: { requests: 2 } } as const;
    const show = (from: typeof unpriced | typeof paid & Record<string, unknown>) =>
      render({ ...usage, route_switch: { at_ms: 1, from, to: {} } }, timeline);
    assert.doesNotMatch(show(unpriced), /\$0\.25/);
    // Refused before any request, or answered in a new turn: nothing is missing from this one.
    assert.match(show({ ...unpriced, turn_request_totals: { requests: 0 } }), /\$0\.25/);
    assert.match(show({ ...paid, turn_id: "refused" }), /\$0\.25/);
  });
}

test("chat shows historical cache hits without claiming a reuse window", () => {
  const html = render(usage);
  // TASK-3062: the receipt line no longer shows the cache-hit share at all.
  assert.doesNotMatch(html, /17% cached|context read from cache/);
  assert.doesNotMatch(html, /cache[- ]expired|reuse window/i);
});

test("live parser keeps frozen billing and cost provenance", () => {
  const parsed = parseTurnUsageEvent({ turn_id: "turn", bot_id: "fixture", token_usage: {
    ...usage, cost_source: "catalog_pricing", route_switch: { at_ms: 1, from: { total_cost_usd: 0.5 }, to: {} },
  } });
  assert.equal(parsed?.usage.route_switch?.from.total_cost_usd, 0.5);
  assert.equal(parsed?.usage.cost_kind, "billed");
  assert.equal(parsed?.usage.cost_source, "catalog_pricing");
  assert.deepEqual(parsed?.usage.access_path, access("metered"));
});

test("invalid dollar values never become a recorded cost", () => {
  for (const amount of [NaN, Infinity, -1]) {
    assert.equal(recordedTurnCost({ total_cost_usd: amount }, "metered").usd, null);
  }
  assert.equal(recordedTurnCost({ ...usage, cost_source: "catalog_pricing" }, "metered").estimated, true);
});
