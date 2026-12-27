import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import ComposerStatusWidgets from "../ComposerStatusWidgets";
import { TurnUsageDetails } from "../ContextPill";
import { ChatStreamProvider } from "../stream/ChatStreamContext";
import { VoiceCallProvider } from "../../VoiceCallContext";
import type { Message, TokenUsage } from "../messageTypes";
import { clearBotLiveTurnUsage, completeLiveTurnUsage, publishLiveTurnUsage } from "./liveTurnUsage";
import { selectComposerUsage } from "./composerUsage";
import { parseTurnUsageEvent } from "./turnUsageEvent";

const seed: TokenUsage = { input_tokens: 11200, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 0, usage_status: "estimated", total_cost_usd: 0 };
const measured: TokenUsage = { input_tokens: 5000, cache_read_tokens: 125000, cache_creation_tokens: 0, output_tokens: 1234, usage_status: "partial" };
// Match the app's query context without sharing cached state between renders.
function renderWithQueryClient(element: React.ReactNode): string {
  return renderToStaticMarkup(React.createElement(QueryClientProvider,
    { client: new QueryClient() }, element));
}

const messages: Message[] = [
  { id: "reset", role: "assistant", content: "Session reset", tokenUsage: seed },
  { id: "user", role: "user", content: "Work" },
];
// `_active` stays in the signature so each case still names the turn phase it models;
// the widget itself no longer takes a turn flag (TASK-3227 moved the timer to the status label).
function render(bot: string, _active: boolean, rows = messages, mobile = false): string {
  return renderWithQueryClient(React.createElement(VoiceCallProvider, null,
    React.createElement(ChatStreamProvider, null,
      React.createElement(ComposerStatusWidgets, { messages: rows, selectedBot: bot, isMobile: mobile, isTyping: false }))));
}

test("measured context survives a transient inactive flag between text and tools", () => {
  const bot = "usage-tool-cycle";
  publishLiveTurnUsage({ botId: bot, turnId: bot, userMessageId: "user", model: null, usage: measured, updatedAt: 100 });
  // Desktop row and the phone "…" menu status slot (TASK-2490) both render the
  // desktop-shaped widget; the one-row phone composer itself shows no usage.
  for (const active of [true, false, true, false]) {
    const html = render(bot, active);
    assert.ok(html.includes("130.0k"), `lost measurement: active=${active}`);
    assert.ok(!html.includes("11.2k"));
    assert.equal(render(bot, active, messages, true), "");
  }
});

test("seed estimates do not pretend to be measured input/cache/output or provider cost", () => {
  const html = renderWithQueryClient(React.createElement(TurnUsageDetails, { usage: seed, selectedBot: "usage-estimate" }));
  assert.match(html, /estimate/i);
  assert.ok(!html.includes("Fresh input"));
  assert.ok(!html.includes("Cache read"));
  assert.ok(!html.includes("Output"));
  assert.ok(!html.includes("$0.00"));
});

test("completion retains final usage until the corresponding persisted reply arrives", () => {
  const bot = "usage-complete";
  publishLiveTurnUsage({ botId: bot, turnId: bot, userMessageId: "user", model: null, usage: measured, updatedAt: 100 });
  completeLiveTurnUsage({ botId: bot, turnId: bot, completedAt: 200,
    usage: { ...measured, cache_read_tokens: 135000, usage_status: "final" } });
  assert.match(render(bot, false), /140\.0k/);
  // A delayed live frame cannot resurrect or demote the completed turn.
  publishLiveTurnUsage({ botId: bot, turnId: bot, userMessageId: "user", model: null, usage: seed, updatedAt: 300 });
  assert.match(render(bot, false), /140\.0k/);
  const persisted: Message[] = [...messages, { id: "reply", role: "assistant", replyToMessageId: "user", content: "Done",
    tokenUsage: { ...measured, cache_read_tokens: 145000, usage_status: "final" } }];
  assert.match(render(bot, false, persisted), /150\.0k/);
});

test("abort without terminal usage keeps the last partial measurement", () => {
  const bot = "usage-abort";
  publishLiveTurnUsage({ botId: bot, turnId: bot, userMessageId: "user", model: null, usage: measured, updatedAt: 100 });
  completeLiveTurnUsage({ botId: bot, turnId: bot, completedAt: 200 });
  assert.match(render(bot, false), /130\.0k/);
});

test("a turn that failed before any usage keeps the last known context", () => {
  const bot = "usage-failed-early";
  const rows: Message[] = [
    { id: "first", role: "user", content: "Hi" },
    { id: "reply", role: "assistant", replyToMessageId: "first", content: "Hello", tokenUsage: measured },
    { id: "failed", role: "user", content: "Again" },
  ];
  // What the backend sends for such a turn: cache metadata, no token counts.
  const usage = { prompt_cache: { sdk_ttl: "not_applicable", route: "proxy" } };
  completeLiveTurnUsage({ botId: bot, turnId: bot, userMessageId: "failed", usage, completedAt: 200 });
  assert.match(render(bot, false, rows), /130\.0k/);
  assert.doesNotMatch(render(bot, false, rows), /NaN/);
  // A chat's first message failing leaves nothing to count.
  assert.equal(render(bot, false, rows.slice(2)), render("usage-never-used", false, rows.slice(2)));
});

test("completion can recover usage when the browser missed all live frames", () => {
  const bot = "usage-recover";
  completeLiveTurnUsage({ botId: bot, turnId: bot, userMessageId: "user", usage: measured, completedAt: 200 });
  assert.match(render(bot, false), /130\.0k/);
});

test("stale, estimated and zero placeholders cannot replace a measurement; newer smaller measurements can", () => {
  const bot = "usage-order";
  const publish = (usage: TokenUsage, updatedAt: number) => publishLiveTurnUsage({ botId: bot, turnId: bot, userMessageId: "user", model: null, usage, updatedAt });
  publish(measured, 100);
  publish({ ...measured }, 200); // same value still advances the ordering watermark
  publish({ ...measured, cache_read_tokens: 1000 }, 150);
  assert.match(render(bot, true), /130\.0k/);
  publish(seed, 300);
  publish({ ...seed, input_tokens: 0, usage_status: "partial" }, 400);
  assert.match(render(bot, true), /130\.0k/);
  // Genuine compaction / a newer valid smaller context is NOT max-clamped.
  publish({ ...measured, cache_read_tokens: 15000 }, 500);
  assert.match(render(bot, true), /20\.0k/);
});

test("reset invalidates retained usage and ignores late frames from the old turn", () => {
  const bot = "usage-reset";
  const frame = { botId: bot, turnId: bot, userMessageId: "user", model: null, usage: measured, updatedAt: 100 };
  publishLiveTurnUsage(frame);
  clearBotLiveTurnUsage(bot);
  publishLiveTurnUsage({ ...frame, updatedAt: 200 });
  assert.match(render(bot, false), /~11\.2k/);
  publishLiveTurnUsage({ ...frame, turnId: `${bot}-new`, updatedAt: 300 });
  assert.match(render(bot, true), /130\.0k/);
});

test("selection cannot leak another bot or a hidden thread/user's measurement", () => {
  const entry = { botId: "same-bot", turnId: "turn", userMessageId: "user", model: null, usage: measured, updatedAt: 100 };
  assert.equal(selectComposerUsage("other-bot", messages, [entry])?.usage, seed);
  assert.equal(selectComposerUsage("same-bot", messages.slice(0, 1), [entry])?.usage, seed);
  assert.equal(selectComposerUsage("same-bot", [{ id: "foreign-user", role: "user", content: "Elsewhere" }], [entry]), null);
});

test("a newer reset row is a history barrier even before its event arrives", () => {
  const entry = { botId: "bot", turnId: "old", userMessageId: "user", model: null, usage: measured, updatedAt: 100 };
  const rows: Message[] = [...messages, { id: "reset2", role: "assistant", content: "New", tokenUsage: { ...seed, input_tokens: 2000 } }];
  assert.equal(selectComposerUsage("bot", rows, [entry])?.usage.input_tokens, 2000);
});

test("concurrent turns select by conversation order, not the last network arrival", () => {
  const older = { botId: "bot", turnId: "old", userMessageId: "user", model: null, usage: measured, updatedAt: 500 };
  const newer = { ...older, turnId: "new", userMessageId: "user2", updatedAt: 100, usage: { ...measured, input_tokens: 15000 } };
  const rows: Message[] = [...messages, { id: "user2", role: "user", content: "Newer" }];
  assert.equal(selectComposerUsage("bot", rows, [older, newer])?.usage, newer.usage);
  const final: Message = { id: "reply2", role: "assistant", replyToMessageId: "user2", content: "Done", tokenUsage: newer.usage };
  assert.equal(selectComposerUsage("bot", [...rows, final], [older])?.usage, newer.usage);
});

test("live measurements update a partially hydrated reply for the same turn", () => {
  const rows: Message[] = [...messages, { id: "reply", role: "assistant", replyToMessageId: "user", content: "Working", tokenUsage: { ...measured, cache_read_tokens: 1000 } }];
  const entry = { botId: "bot", turnId: "turn", userMessageId: "user", model: null, usage: measured, updatedAt: 100 };
  assert.equal(selectComposerUsage("bot", rows, [entry])?.usage, measured);
});

test("HTTP/SSE parsing preserves estimate provenance and display marks the estimate", () => {
  const entry = parseTurnUsageEvent({ turn_id: "estimate-provenance", bot_id: "bot", token_usage: { ...seed, resident_source: "session_seed_char_estimate" }, ts: 1 });
  assert.equal(entry?.usage.resident_source, "session_seed_char_estimate");
  assert.match(render("no-live-estimate", false), /~11\.2k/);
  assert.match(render("no-live-estimate", false), /Estimated restored context/);
});

test("measured cache breakdown stays intact; reset zeros do not invent an API call", () => {
  const html = renderWithQueryClient(React.createElement(TurnUsageDetails, { usage: measured, selectedBot: "usage-details" }));
  assert.match(html, /Latest measured context/);
  assert.match(html, /Fresh input/);
  assert.match(html, /125,000/);
  assert.match(html, /1,234/);
  const reset = renderWithQueryClient(React.createElement(TurnUsageDetails, { usage: { ...seed, input_tokens: 0, usage_status: "reset" }, selectedBot: "usage-reset-details" }));
  assert.match(reset, /New session/);
  assert.ok(!reset.includes("Fresh input"));
  assert.ok(!reset.includes("$0.00"));
});

test("TASK-827: zero cache-write row shows only for Anthropic or unknown turns", () => {
  const path = (vendor: string) => ({ key: `${vendor}-x`, vendor, protocol: "p", billing_mode: "subscription" as const });
  const zero = { ...measured, cache_creation_tokens: 0 };
  const openai = renderWithQueryClient(React.createElement(TurnUsageDetails, { usage: { ...zero, access_path: path("openai") }, selectedBot: "cw-openai" }));
  assert.match(openai, /Cache read/);
  assert.ok(!openai.includes("Cache write"));
  const anthropic = renderWithQueryClient(React.createElement(TurnUsageDetails, { usage: { ...zero, access_path: path("anthropic") }, selectedBot: "cw-anthropic" }));
  assert.match(anthropic, /Cache write/);
  const unknown = renderWithQueryClient(React.createElement(TurnUsageDetails, { usage: zero, selectedBot: "cw-unknown" }));
  assert.match(unknown, /Cache write/);
  const nonzero = renderWithQueryClient(React.createElement(TurnUsageDetails, { usage: { ...measured, cache_creation_tokens: 9, access_path: path("openai") }, selectedBot: "cw-nonzero" }));
  assert.match(nonzero, /Cache write/);
});
