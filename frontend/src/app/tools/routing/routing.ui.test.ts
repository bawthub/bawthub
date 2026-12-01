import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { AutoRouteTarget } from "./AutoRouteTarget";
import { RoutingPreviewPanel } from "./RoutingPreviewPanel";
import { routingKey, type RoutingCandidate } from "./api";

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const candidates: RoutingCandidate[] = [
    { bot_id: "bot-a", enabled: true, configurable: true, eligible: true, available: true, last_message_at: null, pending_routes: 0, exclusion_reasons: [] },
    { bot_id: "bot-off", enabled: false, configurable: true, eligible: false, available: false, last_message_at: null, pending_routes: 0, exclusion_reasons: ["not_enabled"] },
  ];
  client.setQueryData([...routingKey("alice"), "config"], { candidates });
  client.setQueryData(["model-catalog", "endpoints", "routing"], { endpoints: [] });
  client.setQueryData(["model-catalog", "endpoints", "routing", "schedule"], { endpoints: [] });
  client.setQueryData(["bots"], [{ slug: "bot-a", name: "Bot A" }, { slug: "bot-off", name: "Bot Off" }]);
  return { client, candidates, render: (element: React.ReactElement) => renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, element))) };
}

test("schedule automatic target exposes explicit full-pool choice and non-sending preview", () => {
  const { client, render } = setup();
  try {
    const html = render(createElement(AutoRouteTarget, { user: "alice", candidates: null, model: null, onChange: () => {} }));
    assert.match(html, /Use all opted-in bots/);
    assert.match(html, /checked=""/);
    assert.match(html, /1 bots opted in/);
    assert.match(html, /Preview selection/);
    assert.match(html, /no message is sent/);
    assert.doesNotMatch(html, /Include bot-off/);
  } finally { client.clear(); }
});
test("empty explicit subset is visible and disables preview instead of expanding to all bots", () => {
  const { client, render } = setup();
  try {
    const html = render(createElement(AutoRouteTarget, { user: "alice", candidates: [], model: null, onChange: () => {} }));
    assert.match(html, /Choose at least one bot/);
    assert.match(html, /Include bot-a in this schedule/);
    assert.match(html, /disabled=""[^>]*>.*?Preview selection/);
    assert.doesNotMatch(html, /Include bot-off/);
  } finally { client.clear(); }
});
test("saved unavailable subset remains removable and is not silently discarded", () => {
  const { client, render } = setup();
  try {
    const html = render(createElement(AutoRouteTarget, { user: "alice", candidates: ["bot-off", "bot-removed"], model: null, onChange: () => {} }));
    assert.match(html, /No longer opted in/);
    assert.match(html, /Include bot-off in this schedule/);
    assert.match(html, /bot-removed/);
    assert.match(html, /Remove unavailable bot/);
  } finally { client.clear(); }
});
test("preview response is scoped to exact owner and model/context inputs", () => {
  const { client, candidates, render } = setup();
  const input = { model_endpoint_id: 42, session_policy: "continue" as const, scope: "personal" as const };
  client.setQueryData([...routingKey("alice"), "preview", input, 0], { state: "selected", selected_bot_id: "bot-a", reason: "Oldest available message", candidates });
  try {
    assert.match(render(createElement(RoutingPreviewPanel, { user: "alice", input })), /Would route to/);
    assert.doesNotMatch(render(createElement(RoutingPreviewPanel, { user: "bob", input })), /Would route to/);
    assert.doesNotMatch(render(createElement(RoutingPreviewPanel, { user: "alice", input: { ...input, model_endpoint_id: 99 } })), /Would route to/);
    assert.doesNotMatch(render(createElement(RoutingPreviewPanel, { user: "alice", input: { ...input, session_policy: "reset_without_history" } })), /Would route to/);
    assert.doesNotMatch(render(createElement(RoutingPreviewPanel, { user: "alice", input, configurationVersion: 1 })), /Would route to/);
  } finally { client.clear(); }
});
