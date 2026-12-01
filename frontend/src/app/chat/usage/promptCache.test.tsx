import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TurnUsageDetails } from "../ContextPill";
import { TurnStats } from "../TurnStats";
import { normalizeHistoryPayload } from "../history/normalize";
import type { TokenUsage } from "../messageTypes";
import { parseTurnUsageEvent } from "./turnUsageEvent";

const counts = { input_tokens: 500, cache_read_tokens: 1_200, cache_creation_tokens: 1_000, output_tokens: 40 };
const observed = 1_700_000_000_000;
const long = { route: "native", sdk_ttl: "1h", observed_at_ms: observed, estimated_reuse_until_ms: observed + 3_600_000 };

function fromHistory(tokenUsage: unknown): TokenUsage | undefined {
  return normalizeHistoryPayload({ messages: [{ id: "a", role: "assistant", token_usage: tokenUsage }] })
    .messages[0].tokenUsage;
}

function render(node: React.ReactElement) {
  return renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);
}

function details(usage: TokenUsage) {
  return render(<TurnUsageDetails usage={usage} selectedBot="test-cache-ttl" />);
}

test("live and reloaded turn usage label a native write estimate, not current cache state", () => {
  const wire = { ...counts, prompt_cache: long };
  const live = parseTurnUsageEvent({ bot_id: "test-cache-ttl", turn_id: "t1", token_usage: wire });
  for (const usage of [live?.usage, fromHistory(wire)]) {
    assert.deepEqual(usage?.prompt_cache, long);
    const html = details(usage!);
    assert.match(html, /SDK cache TTL: 1h/);
    assert.match(html, /Observed write: estimated reuse until/);
    assert.match(html, /does not show the session’s current cache state/);
  }
});

test("a shorter resumed turn reports its setting without shortening a historical estimate", () => {
  const resumed = fromHistory({ ...counts, prompt_cache: { route: "native", sdk_ttl: "5m" } });
  assert.match(details(resumed!), /SDK cache TTL: 5m/);
  assert.doesNotMatch(details(resumed!), /estimated reuse|expired/i);
  assert.match(details(fromHistory({ ...counts, prompt_cache: long })!), /Observed write: estimated reuse until/);
});

test("unset and proxy metadata survive without inventing context or an estimate", () => {
  for (const [route, sdk_ttl, label] of [
    ["native", "unset", "Not set"],
    ["proxy", "not_applicable", "Not applicable on this route"],
  ]) {
    const wire = { prompt_cache: { route, sdk_ttl } };
    const live = parseTurnUsageEvent({ bot_id: "test-cache-ttl", turn_id: "t2", token_usage: wire });
    const reloaded = fromHistory(wire);
    assert.deepEqual(live?.usage, reloaded);
    const html = details(reloaded!);
    assert.match(html, new RegExp(`SDK cache TTL: ${label}`));
    assert.match(html, /Context unavailable/);
    assert.doesNotMatch(html, /Fresh input|estimated reuse|expired/i);
    const footer = render(<TurnStats model={null} usage={reloaded!} selectedBot="test-cache-ttl" durationLabel="" toolCount={0} />);
    assert.match(footer, /data-turn-metrics[^>]*aria-haspopup="dialog"/);
    assert.match(footer, />Cache TTL</);
  }
});

test("missing, inconsistent, and malformed metadata never invent a countdown", () => {
  assert.doesNotMatch(details(fromHistory(counts)!), /SDK cache TTL/);
  for (const prompt_cache of [
    { ...long, estimated_reuse_until_ms: observed + 300_000 },
    { ...long, route: "legacy_native" },
    { ...long, route: "proxy" },
  ]) {
    assert.doesNotMatch(details(fromHistory({ ...counts, prompt_cache })!), /estimated reuse|expired/i);
  }
});
