import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolActivityCall } from "./agentActivity";
import { mapToolEventsByMessageId, upsertStreamingToolCall } from "./agentActivity";
import {
  buildResponseScope, cacheHitPercent, formatDuration, formatTokenCount, ingestLlmResponsesFromEvents, mergeLlmResponse, parseLlmResponse,
  splitAtResponseStarts, useLlmResponseStore,
} from "./llmResponses";
import { GroupedToolCards } from "../GroupedToolCards";
import { ResponseDividerLine } from "../ResponseDivider";
import { buildTurnModel } from "../turnModel";
import { handleLlmResponse } from "../unifiedToolEventHandlers";

const base: ToolActivityCall = {
  key: "k", turnId: "turn-1", messageId: "m", createdAt: "2026-11-06T00:00:00Z",
  index: 1, iteration: 1, name: "Bash", arguments: {}, status: "completed", result: "ok",
};
const mk = (id: string, responseId?: string, extra: Partial<ToolActivityCall> = {}): ToolActivityCall =>
  ({ ...base, key: id, toolUseId: id, responseId, ...extra });
const text = (html: string) => html.replace(/<[^>]*>/g, "");

const wire = (patch: Record<string, unknown> = {}) => ({
  response_id: "msg_1", host_parent: null, ordinal: 2, model: "claude-opus-5-5",
  usage: { input_tokens: 12400, cache_read_tokens: 10800, cache_write_tokens: 0 }, usage_state: "provisional",
  ...patch,
});

test("merge is idempotent: max counters, sticky identity/ordinal, monotonic state", () => {
  const first = parseLlmResponse(wire())!;
  const replay = mergeLlmResponse(first, parseLlmResponse(wire())!);
  assert.deepEqual(replay, first, "duplicate delivery changes nothing (no doubling)");
  const final = mergeLlmResponse(replay, parseLlmResponse(wire({
    ordinal: 9, usage: { output_tokens: 620 }, usage_state: "final",
  }))!);
  assert.equal(final.ordinal, 2, "an established call is never renumbered");
  assert.deepEqual(final.usage, { inputTokens: 12400, cacheReadTokens: 10800, cacheWriteTokens: 0, outputTokens: 620 });
  assert.equal(final.usageState, "final");
  const stale = mergeLlmResponse(final, parseLlmResponse(wire({ usage: { input_tokens: 5 }, usage_state: "partial" }))!);
  assert.equal(stale.usageState, "final");
  assert.equal(stale.usage.inputTokens, 12400);
});

test("unusable wire rows are ignored; missing usage is absent, not zero", () => {
  assert.equal(parseLlmResponse({ usage: {} }), null);
  assert.equal(parseLlmResponse(null), null);
  const bare = parseLlmResponse({ response_id: "r", usage: { input_tokens: -1, output_tokens: "7" } })!;
  assert.deepEqual(bare.usage, {});
  assert.equal(bare.ordinal, undefined);
});

test("history hydration and live events converge on the same record", () => {
  ingestLlmResponsesFromEvents([{ turn_id: "turn-h", responses: [wire({ usage_state: "final", usage: { input_tokens: 100, output_tokens: 7 } })] }]);
  handleLlmResponse({ _type: "llm_response", turn_id: "turn-h", bot_id: "b", ...wire({ usage: { input_tokens: 90 } }) } as never);
  const rec = useLlmResponseStore.getState().byTurn["turn-h"].msg_1;
  assert.deepEqual([rec.ordinal, rec.usage.inputTokens, rec.usage.outputTokens, rec.usageState], [2, 100, 7, "final"]);
  const before = useLlmResponseStore.getState().byTurn;
  ingestLlmResponsesFromEvents([{ turn_id: "turn-h", responses: [wire({ usage: { input_tokens: 100 } })] }]);
  assert.equal(useLlmResponseStore.getState().byTurn, before, "no-op replay keeps store identity");
});

test("the production SSE dispatcher routes llm_response into the store", async () => {
  const { dispatchUnifiedEvent } = await import("../useUnifiedEventStream");
  dispatchUnifiedEvent(JSON.stringify({ _type: "llm_response", turn_id: "turn-sse", bot_id: "b", ...wire({ ordinal: 1 }) }));
  dispatchUnifiedEvent(JSON.stringify({ _type: "llm_response", turn_id: "turn-sse", bot_id: "b", replayed: true, ...wire({ ordinal: 1 }) }));
  const rec = useLlmResponseStore.getState().byTurn["turn-sse"].msg_1;
  assert.deepEqual([rec.ordinal, rec.usage.inputTokens], [1, 12400]);
});

test("tool membership is first-known identity across live start, replay and history", () => {
  let calls = upsertStreamingToolCall([], { messageId: "m", turnId: "t", name: "Read", callId: "c1", toolUseId: "tu1", responseId: "msg_1" });
  calls = upsertStreamingToolCall(calls, { messageId: "m", turnId: "t", name: "Read", callId: "c1", toolUseId: "tu1" });
  calls = upsertStreamingToolCall(calls, { messageId: "m", turnId: "t", name: "Read", callId: "c1", toolUseId: "tu1", responseId: "msg_2" });
  assert.equal(calls[0].responseId, "msg_1");
  const history = mapToolEventsByMessageId([{ turn_id: "t", message_id: "m", tool_calls: [
    { name: "Read", call_id: "c1", tool_use_id: "tu1", response_id: "msg_1" },
    { name: "Read", call_id: "c2", tool_use_id: "tu2", response_id: null },
  ] }]).m;
  assert.deepEqual(history.map((c) => c.responseId), ["msg_1", undefined]);
});

test("a divider precedes only each response's first call in scope; narration never repeats it", () => {
  const calls = [mk("a", "r1"), mk("b", "r1"), mk("c", "r2"), mk("legacy"), mk("d", "r1")];
  const scope = buildResponseScope(calls);
  assert.equal(scope.toolCount.get("r1"), 3);
  const segments = splitAtResponseStarts(calls, (c) => c, scope);
  assert.deepEqual(segments.map((s) => [s.startsResponse, s.items.map((c) => c.key)]), [
    ["r1", ["a", "b"]], ["r2", ["c", "legacy", "d"]],
  ]);
  // A run after narration that continues r1 opens with no divider.
  assert.deepEqual(splitAtResponseStarts([calls[4]], (c) => c, scope).map((s) => s.startsResponse), [undefined]);
  // Legacy rows without identity keep today's rendering.
  assert.deepEqual(splitAtResponseStarts([mk("x"), mk("y")], (c) => c, buildResponseScope([])).length, 1);
});

test("turn model scopes top-level calls separately from subagent children", () => {
  const model = buildTurnModel({
    content: "", streaming: false,
    calls: [mk("agent", "r1", { name: "Agent" }), mk("child", "s1", { parentToolUseId: "agent" }), mk("e", "r2")],
  });
  assert.deepEqual([...model.responseScope!.firstCall.keys()], ["r1", "r2"]);
  assert.equal(model.childrenByParent.get("agent")?.[0].responseId, "s1");
});

test("centered divider: unboxed text and equal edge-to-edge rules, with final output only", () => {
  const calls = [mk("a", "r1"), mk("b", "r1"), mk("c", "r1"), mk("d", "r1"), mk("e")];
  const html = renderToStaticMarkup(<GroupedToolCards items={calls} getName={(c) => c.name} getKey={(c) => c.key}
    getCall={(c) => c} responseScope={buildResponseScope(calls)} renderCard={(c) => <span>{c.key}</span>} />);
  assert.equal(html.match(/role="separator"/g)?.length, 1);
  assert.match(html, /class="py-1 @md\/tool-groups:py-2"><div role="separator"/, "adds equal vertical padding only around the divider");
  assert.ok(html.indexOf('role="separator"') < html.indexOf(">a</span>"), "divider precedes the response's first card");
  // Before its record arrives the boundary still shows, without invented metrics.
  assert.match(text(html), /^Call·4 tools/);

  const provisional = parseLlmResponse(wire({ response_id: "r1", ordinal: 3 }))!;
  const line = renderToStaticMarkup(<ResponseDividerLine responseId="r1" tools={4} info={provisional} />);
  assert.doesNotMatch(line, /rounded-full|border|backdrop-blur|bg-white\/2/);
  assert.match(line, /grid-cols-\[minmax\(0,1fr\)_minmax\(0,auto\)_minmax\(0,1fr\)\]/);
  assert.equal(line.match(/aria-hidden="true" class="h-px bg-white\/16"/g)?.length, 2);
  assert.equal(text(line), "Call 3·4 tools·opus-5-5·↑12.4k…·cache 87%");
  assert.match(line, /hidden truncate @\[32rem\]\/response:inline">opus-5-5/, "model drops in a narrow chat");
  assert.match(line, /<span class="shrink-0 tabular-nums">cache 87%<\/span>/, "hit rate shows at every width");
  assert.match(line, /title="[^"]*cache read 10,800 · cache write 0[^"]*cache hit 87%/, "exact counts stay in the detail");
  assert.match(line, /title="[^"]*Usage provisional/);
  const final = mergeLlmResponse(provisional, parseLlmResponse(wire({ response_id: "r1", usage: { output_tokens: 620 }, usage_state: "final" }))!);
  assert.equal(text(renderToStaticMarkup(<ResponseDividerLine responseId="r1" tools={4} info={final} />)),
    "Call 3·4 tools·opus-5-5·↑12.4k ↓620·cache 87%");
  const partial = parseLlmResponse(wire({ response_id: "r1", usage_state: "partial", usage: { output_tokens: 9 } }))!;
  assert.doesNotMatch(text(renderToStaticMarkup(<ResponseDividerLine responseId="r1" tools={1} info={partial} />)), /↓/);
});

test("a card joining the run never resizes the dividers already above it", () => {
  const dividers = (calls: ToolActivityCall[]) => renderToStaticMarkup(
    <GroupedToolCards items={calls} getName={(c) => c.name} getKey={(c) => c.key} getCall={(c) => c}
      responseScope={buildResponseScope(calls)} minimalDivider={(c) => c.name === "Bash"} renderCard={(c) => <i>{c.key}</i>} />,
  ).match(/<div(?: class="py-1 @md\/tool-groups:py-2")?><div role="separator"/g);
  const bash = [mk("a", "r1"), mk("b", "r2")];
  const thin = '<div><div role="separator"';
  const full = '<div class="py-1 @md/tool-groups:py-2"><div role="separator"';
  assert.deepEqual(dividers(bash), [thin, thin]);
  assert.deepEqual(dividers([...bash, mk("c", "r3", { name: "Edit" })]), [thin, thin, full]);
});

test("no scope or no identity keeps the existing markup", () => {
  const calls = [mk("a"), mk("b")];
  const html = renderToStaticMarkup(<GroupedToolCards items={calls} getName={(c) => c.name} getKey={(c) => c.key}
    getCall={(c) => c} renderCard={(c) => <span>{c.key}</span>} />);
  assert.doesNotMatch(html, /separator/);
});

test("token counts stay compact", () => {
  assert.deepEqual([620, 12400, 108_000, 1_250_000].map(formatTokenCount), ["620", "12.4k", "108k", "1.3M"]);
});

test("cache hit rate: read over total prompt, omitted when unknown", () => {
  assert.equal(cacheHitPercent({ inputTokens: 29_700, cacheReadTokens: 29_100, cacheWriteTokens: 300 }), 98);
  assert.equal(cacheHitPercent({ inputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 1000 }), 0, "a real cold write is a true 0%");
  assert.equal(cacheHitPercent({ inputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 }), undefined);
  assert.equal(cacheHitPercent({ inputTokens: 1000 }), undefined);
  assert.equal(cacheHitPercent({ cacheReadTokens: 500 }), undefined);
  assert.equal(cacheHitPercent(undefined), undefined);
  assert.equal(cacheHitPercent({ inputTokens: 100_000, cacheReadTokens: 99_990 }), 99, "never rounds a miss up to 100%");
  assert.equal(cacheHitPercent({ inputTokens: 100_000, cacheReadTokens: 10 }), 1, "never rounds a hit down to 0%");
  const none = parseLlmResponse(wire({ response_id: "r9", usage: { input_tokens: 500 } }))!;
  assert.doesNotMatch(text(renderToStaticMarkup(<ResponseDividerLine responseId="r9" tools={1} info={none} />)), /cache/);
});

test("model wait: parsed, first-known wins, shown with amber at >= 20s, unknown omitted", () => {
  const a = parseLlmResponse(wire({ response_id: "r1", wait_ms: 3200 }))!;
  assert.equal(a.waitMs, 3200);
  assert.equal(parseLlmResponse(wire({ wait_ms: -1, stream_ms: "9" }))!.waitMs, undefined);
  const merged = mergeLlmResponse(a, parseLlmResponse(wire({ response_id: "r1", wait_ms: 1, stream_ms: 1800 }))!);
  assert.equal(merged.waitMs, 3200);
  assert.equal(merged.streamMs, 1800);
  assert.equal(mergeLlmResponse(merged, parseLlmResponse(wire({ response_id: "r1" }))!).streamMs, 1800);

  const line = renderToStaticMarkup(<ResponseDividerLine responseId="r1" tools={2} info={{ ...merged, usage: { ...merged.usage, outputTokens: 620 } }} />);
  assert.match(text(line), /·cache 87%·wait 3\.2s$/);
  assert.match(line, /data-response-wait="ok" class="shrink-0 tabular-nums">wait 3.2s/);
  assert.match(line, /<span class="hidden @\[32rem\]\/response:inline"> ↓620<\/span>/, "output yields to the wait in a narrow chat");
  assert.match(line, /title="[^"]*Waited 3.2s for first token · streamed 1.8s \(measured at the bridge; includes Claude Code overhead and SDK retries\)/);

  const slow = renderToStaticMarkup(<ResponseDividerLine responseId="r1" tools={1} info={{ ...a, waitMs: 20_000 }} />);
  assert.match(slow, /data-response-wait="slow" class="shrink-0 tabular-nums text-amber-300\/80">wait 20s/);

  const old = renderToStaticMarkup(<ResponseDividerLine responseId="r1" tools={1}
    info={{ ...parseLlmResponse(wire())!, usage: { inputTokens: 10, outputTokens: 5 } }} />);
  assert.doesNotMatch(old, /wait|Waited/);
  assert.match(old, /↓5/);
  assert.doesNotMatch(old, /response:inline"> ↓/, "without a wait the output count stays at every width");
});

test("durations stay compact", () => {
  assert.deepEqual([0, 850, 3249, 9_960, 42_400, 125_000, 4_500_000].map(formatDuration), ["0ms", "850ms", "3.2s", "10s", "42s", "2m 05s", "1h 15m"]);
});
