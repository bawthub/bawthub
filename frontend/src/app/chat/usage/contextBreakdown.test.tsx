import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TurnUsageDetails } from "../ContextPill";
import type { Message, TokenUsage } from "../messageTypes";
import { normalizeHistoryTurnStats } from "../history/normalize";
import { contextSegments, parseContextBreakdown } from "./contextBreakdown";
import { contextPercent, contextTokens, normalizeContextUsage } from "./contextUsage";
import { parseTurnUsageEvent } from "./turnUsageEvent";
import { completeLiveTurnUsage, publishLiveTurnUsage, useLiveTurnUsageForMessage } from "./liveTurnUsage";
import { selectComposerUsage } from "./composerUsage";
import { TurnStats } from "../TurnStats";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// TurnUsageDetails resolves the turn provider through react-query; render it inside a fresh
// query context so cases never share cache state.
function renderWithQueryClient(element: React.ReactElement): string {
  return renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{element}</QueryClientProvider>);
}

const breakdown = {
  cli_total_tokens: 53000,
  categories: [
    { name: "Skills", tokens: 22000, isDeferred: false },
    { name: "System prompt", tokens: 12000, isDeferred: false },
    { name: "MCP tools", tokens: 10000, isDeferred: true },
    { name: "Messages", tokens: 9000, isDeferred: false },
  ],
  skills: { total: 30, included: 12, tokens: 22000, top: [{ name: "example-skill", tokens: 8000 }] },
  mcp_tools: { total: 8, tokens: 10000, top: [{ name: "example-tool", tokens: 5000 }] },
  system_prompt_sections: { total: 3, tokens: 12000 },
  memory_files: { total: 2, tokens: 550 },
  message_breakdown: { toolResultTokens: 6000, toolCallTokens: 2000, attachmentTokens: 500, wireAttachmentTokens: 500,
    assistantMessageTokens: 300, userMessageTokens: 200 },
};
const usage: TokenUsage = {
  input_tokens: 20, cache_read_tokens: 52000, cache_creation_tokens: 0, output_tokens: 100,
  context_window: 200000, resident_source: "claude_sdk_context", context_breakdown: breakdown,
};

test("native direct turns use the CLI headline for face and percentage, but keep API usage rows", () => {
  assert.equal(contextTokens(usage), 53000);
  assert.equal(contextTokens({ ...usage, context_breakdown: undefined, resident_tokens: 52991 }), 52991);
  assert.equal(contextPercent(usage), 26.5);
  const html = renderWithQueryClient(<TurnUsageDetails usage={usage} selectedBot="fixture-bot" />);
  assert.match(html, /53\.0k · 27%/);
  assert.match(html, /In the context/);
  assert.match(html, /Skills/);
  assert.match(html, /example-skill/);
  assert.match(html, /example-tool/);
  assert.match(html, /Messages 9,000 total · split estimated from transcript mix/);
  assert.doesNotMatch(html, /Tool results in messages/);
  assert.doesNotMatch(html, /View category table/);
  assert.match(html, /Cache read/);
  assert.match(html, /52,000/);
});

test("proxy usage retains its upstream headline; malformed breakdown falls back to existing rows", () => {
  const proxy = { ...usage, resident_source: "final_iteration_total_input", resident_tokens: 48123 };
  assert.equal(contextTokens(proxy), 48123);
  assert.equal(contextPercent(proxy), 24.0615);
  const proxyHtml = renderWithQueryClient(<TurnUsageDetails usage={proxy} selectedBot="fixture-bot" />);
  assert.match(proxyHtml, /48\.1k · 24%/);
  assert.match(proxyHtml, /Proxy category counts are CLI estimates/);
  assert.match(proxyHtml, /22,000.*51\.2%/);
  assert.doesNotMatch(proxyHtml, /role="tooltip"|context-breakdown-fill/);
  const bad = { ...usage, context_breakdown: { categories: [{ name: "Skills", tokens: Infinity }] } };
  assert.equal(parseContextBreakdown(bad.context_breakdown), null);
  assert.equal(contextTokens(bad), 52020);
  const html = renderWithQueryClient(<TurnUsageDetails usage={bad} selectedBot="fixture-bot" />);
  assert.doesNotMatch(html, /In the context/);
  assert.match(html, /Fresh input/);
  assert.match(html, /Category breakdown unavailable for this turn/);
});

test("a turn without a breakdown says why (TASK-1700)", () => {
  const bare = { ...usage, context_breakdown: undefined };
  const reason = (extra: Partial<typeof usage>) =>
    renderWithQueryClient(<TurnUsageDetails usage={{ ...bare, ...extra }} selectedBot="fixture-bot" />);
  assert.match(reason({ usage_status: "final", context_breakdown_status: "unavailable" }), /didn&#x27;t return the breakdown in time/);
  assert.match(reason({ usage_status: "partial" }), /interrupted or is still running/);
  assert.match(reason({ context_action: "compact" }), /just compacted/);
  assert.match(reason({ usage_status: "final" }), /Category breakdown unavailable for this turn/);
});

test("CLI headline is not erased as a sum of iterations past the window", () => {
  const inflated = { ...usage, input_tokens: 300000, context_window: 100000 };
  const normalized = normalizeContextUsage(inflated);
  assert.equal(normalized.input_tokens, 0); // impossible iteration sum remains clamped
  assert.equal(contextTokens(normalized), 53000); // native headline survives the clamp
});

test("category identities keep a fixed hue/order; unknown names use Other without entering the popup", () => {
  const parsed = parseContextBreakdown({ ...breakdown, categories: [
    breakdown.categories[0], { name: "Future category", tokens: 4 },
    { name: "Free space", tokens: 145000 }, { name: "Autocompact buffer", tokens: 2000 },
    breakdown.categories[1], breakdown.categories[3],
  ] })!;
  const segments = contextSegments(parsed.categories);
  assert.deepEqual(segments.map(({ name, color }) => [name, color]), [
    ["System prompt", "system-prompt"], ["Skills", "skills"], ["Messages", "messages"], ["Other", "other"],
  ]);
  const html = renderWithQueryClient(<TurnUsageDetails usage={{ ...usage, context_breakdown: { ...breakdown, categories: parsed.categories } }} selectedBot="fixture-bot" />);
  assert.doesNotMatch(html, /Future category/);
  assert.match(html, /Other/);
  assert.match(html, /Room before auto-compact.*145,000/);
  assert.match(html, /2,000 token auto-compact buffer reserved separately/);
  assert.doesNotMatch(html, /View category table/);
  assert.doesNotMatch(html, /145,000 category tokens/);
});

test("deferred definitions and capacity do not inflate the chart or obscure the resident prompt", () => {
  const actualShape = { ...breakdown, cli_total_tokens: 69572, categories: [
    { name: "System prompt", tokens: 7766 },
    { name: "System tools", tokens: 8489 },
    { name: "MCP tools", tokens: 2504 },
    { name: "MCP server instructions", tokens: 192 },
    { name: "MCP tools (deferred)", tokens: 244267, isDeferred: true },
    { name: "System tools (deferred)", tokens: 11313, isDeferred: true },
    { name: "Skills", tokens: 2229 },
    { name: "Messages", tokens: 48392 },
    { name: "Autocompact buffer", tokens: 33000 },
    { name: "Free space", tokens: 41272 },
  ], mcp_tools: { total: 345, tokens: 249375, top: [{ name: "example-tool", tokens: 5000 }] } };
  const segments = contextSegments(parseContextBreakdown(actualShape)!.categories);
  assert.equal(segments.reduce((sum, segment) => sum + segment.tokens, 0), 69572);
  assert.equal(segments.find((segment) => segment.name === "MCP tools")?.tokens, 2696);
  const html = renderWithQueryClient(<TurnUsageDetails usage={{ ...usage, context_breakdown: actualShape }} selectedBot="fixture-bot" />);
  assert.match(html, /69,572 category tokens/);
  assert.match(html, /Room before auto-compact.*41,272/);
  assert.match(html, /33,000 token auto-compact buffer reserved separately/);
  assert.match(html, /244,267 deferred definition tokens · not loaded/);
  assert.match(html, /System tools available · not loaded.*11,313/);
  assert.doesNotMatch(html, /MCP server instructions|View category table/);
  assert.doesNotMatch(html, /327,720 category tokens/);
});

test("available tool catalog totals and capped lists are distinct from loaded context", () => {
  const top = Array.from({ length: 10 }, (_, index) => ({ name: `item-${index}`, tokens: 1000 - index }));
  const actualShape = { ...breakdown,
    categories: [
      { name: "Skills", tokens: 22000 },
      { name: "MCP tools", tokens: 5300 },
      { name: "MCP tools (deferred)", tokens: 244075, isDeferred: true },
    ],
    skills: { total: 30, included: 12, tokens: 22000, top },
    mcp_tools: { total: 345, tokens: 249375, top },
  };
  const html = renderWithQueryClient(<TurnUsageDetails usage={{ ...usage, context_breakdown: actualShape }} selectedBot="fixture-bot" />);
  assert.match(html, /MCP tools available.*\(345\)/);
  assert.match(html, /Catalog size.*loaded tokens in bar/);
  assert.match(html, /249,375.*catalog tokens/);
  assert.match(html, /Largest 10 of 345/);
  assert.match(html, /Largest 10 of 30/);
  assert.match(html, /MCP tools.*5,300/);
  assert.doesNotMatch(html, /Catalog totals can include deferred definitions/);
});

test("manual compaction reserve is capacity, and a fully loaded catalog is described neutrally", () => {
  const actualShape = { ...breakdown, categories: [
    { name: "MCP tools", tokens: 500 },
    { name: "Messages", tokens: 10000 },
    { name: "Compact buffer", tokens: 3000 },
    { name: "Free space", tokens: 187000 },
  ], mcp_tools: { total: 1, tokens: 500, top: [{ name: "example-tool", tokens: 500 }] } };
  const segments = contextSegments(parseContextBreakdown(actualShape)!.categories);
  assert.equal(segments.reduce((sum, segment) => sum + segment.tokens, 0), 10500);
  const html = renderWithQueryClient(<TurnUsageDetails usage={{ ...usage, context_breakdown: actualShape }} selectedBot="fixture-bot" />);
  assert.match(html, /Free space.*187,000/);
  assert.match(html, /3,000 token compact buffer reserved separately/);
  assert.match(html, /Catalog size.*loaded tokens in bar/);
  assert.doesNotMatch(html, /Room before auto-compact|not loaded in full/);
});

test("Messages uses an exact parent total and a clearly estimated five-way transcript split", () => {
  const actualShape = { ...breakdown, categories: [
    { name: "System prompt", tokens: 10000 },
    { name: "Messages", tokens: 89791 },
  ], message_breakdown: {
    toolResultTokens: 146072, toolCallTokens: 8702, attachmentTokens: 41336, wireAttachmentTokens: 9000,
    assistantMessageTokens: 29399, userMessageTokens: 19904,
  } };
  const parsed = parseContextBreakdown(actualShape)!;
  const segments = contextSegments(parsed.categories, parsed.messageBreakdown);
  assert.deepEqual(segments.map(({ name, tokens, estimated }) => [name, tokens, estimated ?? false]), [
    ["System prompt", 10000, false],
    ["Tool results", 61555, true], ["Tool calls", 3667, true],
    ["Attachments", 3793, true], ["Assistant", 12389, true], ["User", 8387, true],
  ]);
  assert.equal(segments.reduce((sum, item) => sum + item.tokens, 0), 99791);
  const html = renderWithQueryClient(<TurnUsageDetails usage={{ ...usage, context_breakdown: actualShape }} selectedBot="fixture-bot" />);
  assert.match(html, /Messages 89,791 total · split estimated from transcript mix/);
  assert.match(html, /Tool results.*≈61,555/);
  assert.match(html, /Attachments.*≈3,793/);
  assert.match(html, /Messages 89,791 total/);
  assert.doesNotMatch(html, /146,072|41,336|Tool results in messages/);
  const incomplete = parseContextBreakdown({ ...actualShape, message_breakdown: {
    toolResultTokens: 146072, toolCallTokens: 8702, attachmentTokens: 41336,
    assistantMessageTokens: 29399, userMessageTokens: 19904,
  } })!;
  assert.equal(incomplete.messageBreakdown, null);
  assert.deepEqual(contextSegments(incomplete.categories, incomplete.messageBreakdown).map(({ name }) => name), ["System prompt", "Messages"]);
});

test("resident reasoning is a counted Messages part beside Assistant, and the mix splits the rest", () => {
  const shape = (reasoning: Record<string, unknown>) => ({ ...breakdown, categories: [
    { name: "System prompt", tokens: 10000 },
    { name: "Messages", tokens: 1000 },
  ], message_breakdown: {
    toolResultTokens: 0, toolCallTokens: 0, attachmentTokens: 0, wireAttachmentTokens: 0,
    assistantMessageTokens: 300, userMessageTokens: 100, ...reasoning,
  } });
  const complete = parseContextBreakdown(shape({ reasoningTokens: 600, reasoningComplete: true }))!;
  const segments = contextSegments(complete.categories, complete.messageBreakdown);
  assert.deepEqual(segments.filter((s) => s.messagePart).map(({ name, tokens, estimated, lowerBound }) =>
    [name, tokens, estimated ?? false, lowerBound ?? false]), [
    ["Tool results", 0, true, false], ["Tool calls", 0, true, false], ["Attachments", 0, true, false],
    ["Assistant", 300, true, false], ["Reasoning", 600, false, false], ["User", 100, true, false],
  ]);
  assert.equal(segments.reduce((sum, item) => sum + item.tokens, 0), 11000);
  const html = renderWithQueryClient(<TurnUsageDetails usage={{ ...usage, context_breakdown: shape({ reasoningTokens: 600, reasoningComplete: true }) }} selectedBot="fixture-bot" />);
  assert.match(html, /Reasoning<\/span><span[^>]*>600 /);
  assert.match(html, /Messages 1,000 total · reasoning from provider counts, the rest estimated from transcript mix/);

  const floor = parseContextBreakdown(shape({ reasoningTokens: 5000 }))!;
  const capped = contextSegments(floor.categories, floor.messageBreakdown).filter((s) => s.messagePart);
  assert.deepEqual(capped.find((s) => s.name === "Reasoning"), {
    name: "Reasoning", color: "message-reasoning", tokens: 1000, messagePart: true, lowerBound: true,
  });
  assert.equal(capped.reduce((sum, item) => sum + item.tokens, 0), 1000);
  const floorHtml = renderWithQueryClient(<TurnUsageDetails usage={{ ...usage, context_breakdown: shape({ reasoningTokens: 5000 }) }} selectedBot="fixture-bot" />);
  assert.match(floorHtml, /Reasoning<\/span><span[^>]*>≥1,000/);

  const none = parseContextBreakdown(shape({}))!;
  assert.equal(none.messageBreakdown?.reasoningTokens, undefined);
  assert.ok(!contextSegments(none.categories, none.messageBreakdown).some((s) => s.name === "Reasoning"));
});

test("the post-DONE update enriches the same completed turn but a late partial cannot replace it", () => {
  const botId = "post-done-breakdown-fixture";
  const turnId = "post-done-breakdown-turn";
  const original = { ...usage, resident_source: "final_iteration_total_input", context_breakdown: undefined };
  const base = { botId, turnId, userMessageId: "user-fixture", model: null, usage: original, updatedAt: 100 };
  publishLiveTurnUsage(base);
  completeLiveTurnUsage({ botId, turnId, completedAt: 200, usage: original });
  publishLiveTurnUsage({ ...base, usage: { ...usage, usage_status: "partial", output_tokens: 1 }, updatedAt: 250 });
  const before = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><TurnStats
    model={null} durationLabel="1s" selectedBot={botId} userMessageId="user-fixture"
    usage={original} toolCount={0} /></QueryClientProvider>);
  assert.match(before, /Context: 52\.0k tokens/);
  publishLiveTurnUsage({ ...base, usage: { ...usage, usage_status: "final" }, updatedAt: 300 });
  // A stale final snapshot (or a partial arriving after completion) cannot demote the breakdown.
  publishLiveTurnUsage({ ...base, updatedAt: 400 });
  const reply = { id: "reply-fixture", role: "assistant" as const, replyToMessageId: "user-fixture", content: "Done", tokenUsage: original };
  const messages = [{ id: "user-fixture", role: "user" as const, content: "Work" }, reply];
  const selected = selectComposerUsage(botId, messages, [{ ...base, usage: { ...usage, usage_status: "final" }, completedAt: 200, updatedAt: 300 }]);
  assert.equal(contextTokens(selected!.usage), 53000);
  const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><TurnStats
    model={null} durationLabel="1s" selectedBot={botId} userMessageId="user-fixture"
    usage={original} toolCount={0} /></QueryClientProvider>);
  assert.match(html, /Context: 53\.0k tokens/);
});

test("the live usage parser keeps the final post-done field; unknown raw labels are not rendered", () => {
  const live = parseTurnUsageEvent({ bot_id: "fixture-bot", turn_id: "turn-1", token_usage: usage });
  assert.deepEqual(live?.usage.context_breakdown, breakdown);
  assert.equal(contextTokens(live!.usage), 53000);
  const malicious = { ...breakdown, categories: [{ name: "<script>alert(1)</script>", tokens: 1 }] };
  assert.equal(parseContextBreakdown(malicious)?.categories[0].name, "<script>alert(1)</script>");
  const html = renderWithQueryClient(<TurnUsageDetails usage={{ ...usage, context_breakdown: malicious }} selectedBot="fixture-bot" />);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /&lt;script&gt;/);
  assert.match(html, /Other/);
});

test("a live failed-read marker reaches the popover; it never demotes a breakdown (TASK-1700)", () => {
  const botId = "marker-fixture";
  const final = { ...usage, resident_source: "final_iteration_total_input", context_breakdown: undefined };
  const Reason = ({ userMessageId }: { userMessageId: string }) => {
    const live = useLiveTurnUsageForMessage(botId, userMessageId);
    return live ? <TurnUsageDetails usage={live.usage} selectedBot={botId} /> : null;
  };
  const marker = parseTurnUsageEvent({ bot_id: botId, turn_id: "marker-turn", trigger_message_id: "u1", ts: 3,
    token_usage: { ...final, usage_status: "final", context_breakdown_status: "unavailable" } })!;
  assert.equal(marker.usage.context_breakdown_status, "unavailable");
  publishLiveTurnUsage({ ...marker, usage: final, updatedAt: 1000 });
  completeLiveTurnUsage({ botId, turnId: "marker-turn", userMessageId: "u1", completedAt: 2000, usage: final });
  assert.match(renderWithQueryClient(<Reason userMessageId="u1" />), /Category breakdown unavailable for this turn/);
  publishLiveTurnUsage(marker);
  assert.match(renderWithQueryClient(<Reason userMessageId="u1" />), /didn&#x27;t return the breakdown in time/);

  // A turn that already has its breakdown keeps it when a marker arrives late.
  const measured = { botId, turnId: "measured-turn", userMessageId: "u2", model: null, usage, updatedAt: 1000 };
  publishLiveTurnUsage(measured);
  completeLiveTurnUsage({ botId, turnId: "measured-turn", userMessageId: "u2", completedAt: 2000, usage });
  publishLiveTurnUsage({ ...marker, turnId: "measured-turn", userMessageId: "u2", updatedAt: 3000 });
  const kept = renderWithQueryClient(<Reason userMessageId="u2" />);
  assert.match(kept, /In the context/);
  assert.doesNotMatch(kept, /didn&#x27;t return/);
});

test("turn request totals render beside the final-request context and survive the live parser", () => {
  const totals = { requests: 3, input_tokens: 229123, cache_read_tokens: 128640, cache_creation_tokens: 0, requests_with_cache_read: 1 };
  const live = parseTurnUsageEvent({ turn_id: "turn-totals", bot_id: "fixture-bot",
    token_usage: { ...usage, turn_request_totals: totals } });
  assert.deepEqual(live?.usage.turn_request_totals, totals);
  const html = renderWithQueryClient(<TurnUsageDetails usage={live!.usage} selectedBot="fixture-bot" />);
  assert.match(html, /53\.0k · 27%/);
  assert.match(html, /Turn totals · all requests/);
  assert.match(html, /3 \(1 cached\)/);
  assert.match(html, /229,123/);
  assert.match(html, /128,640/);
  assert.match(html, /56%/);
  // Malformed or absent totals hide the section rather than rendering zeros.
  const bad = parseTurnUsageEvent({ turn_id: "turn-bad", bot_id: "fixture-bot",
    token_usage: { ...usage, turn_request_totals: { requests: 0, input_tokens: 1 } } });
  assert.equal(bad?.usage.turn_request_totals, undefined);
  assert.doesNotMatch(renderWithQueryClient(<TurnUsageDetails usage={usage} selectedBot="fixture-bot" />), /Turn totals/);
});

test("totals-only usage from a cancelled or errored turn keeps context unknown but shows the totals", () => {
  // Exact ERROR payload from the bridge's fresh-retry regression.
  const totals = { requests: 2, input_tokens: 18200, cache_read_tokens: 18000, cache_creation_tokens: 0, requests_with_cache_read: 2 };
  const live = parseTurnUsageEvent({ turn_id: "turn-error", bot_id: "fixture-bot", token_usage: { turn_request_totals: totals } });
  assert.ok(live);
  assert.equal(live.usage.usage_status, "totals_only");
  assert.deepEqual(live.usage.turn_request_totals, totals);
  assert.equal(contextTokens(live.usage), 0);
  const html = renderWithQueryClient(<TurnUsageDetails usage={live.usage} selectedBot="fixture-bot" />);
  assert.match(html, /Context unavailable/);
  assert.match(html, /2 \(2 cached\)/);
  assert.match(html, /18,200/);
  assert.match(html, /99%/);
  assert.doesNotMatch(html, /Fresh input|Cache write|Output/);
  // Neither totals nor final-request usage: still rejected.
  assert.equal(parseTurnUsageEvent({ turn_id: "turn-empty", bot_id: "fixture-bot", token_usage: {} }), null);
  // History rows persist the same payload.
  assert.deepEqual(normalizeHistoryTurnStats({ token_usage: { turn_request_totals: totals, access_path: null } }).tokenUsage,
    { input_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 0, usage_status: "totals_only", turn_request_totals: totals });
  // The composer keeps the previous measured context rather than a totals-only turn.
  const measured: Message = { id: "a1", role: "assistant", content: "ok", tokenUsage: usage };
  const errored: Message = { id: "a2", role: "assistant", content: "err", tokenUsage: live.usage };
  assert.equal(selectComposerUsage("fixture-bot", [measured, errored], [])?.usage, usage);
  // The footer stays openable for those totals but shows no context size.
  const footer = renderWithQueryClient(<TurnStats model={null} durationLabel="" selectedBot="fixture-bot"
    userMessageId="user-totals" usage={live.usage} toolCount={0} />);
  assert.match(footer, /Show this turn&#x27;s usage/);
  assert.doesNotMatch(footer, /Context:/);
});
