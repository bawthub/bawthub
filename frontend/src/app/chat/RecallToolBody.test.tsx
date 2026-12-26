import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { renderToStaticMarkup } from "react-dom/server";
import RecallToolBody, { RecallResultView } from "./RecallToolBody";
import { ChatPaneBotContext } from "./chatPaneBot";
import { useAppStore } from "@/lib/useAppStore";
import { parseRecallRequest, parseRecallResult } from "./recallResult";
import type { ToolActivityCall } from "./activity/agentActivity";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./toolResults/registry";
import { toolDetail } from "./toolMeta";
import { ToolCardHeaderSummary } from "./ToolCardHeaderInfo";

const ARGS = { request: { query: "Which scope did we choose for working memory?", sources: ["messages", "tasks"], task_ids: [], handle: null } };

function call(result: unknown): ToolActivityCall {
  return {
    key: "recall", name: "mcp__bawthub__context_recall", turnId: "t", messageId: "m", index: 1, iteration: 1,
    createdAt: "2026-10-26T22:00:00Z", status: "completed", arguments: ARGS, result,
  };
}

function markup(node: React.ReactNode, seed: [readonly unknown[], unknown][] = []): string {
  const client = new QueryClient();
  for (const [key, data] of seed) client.setQueryData(key, data);
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>{node}</MemoryRouter>
      </QueryClientProvider>,
    );
  } finally {
    client.clear();
  }
}

function render(result: unknown, expanded = false, seed: [readonly unknown[], unknown][] = []): string {
  const packet = parseRecallResult(result);
  assert.ok(packet, "fixture must parse");
  return markup(
    <RecallResultView call={call(result)} request={parseRecallRequest(ARGS)} packet={packet} expanded={expanded} />,
    seed,
  );
}

const FALLBACK = <div data-generic-fallback="1">generic body</div>;

function renderBody(overrides: Partial<ToolActivityCall>, seed: [readonly unknown[], unknown][] = []): string {
  return markup(
    <ChatPaneBotContext.Provider value="bot-x">
      <RecallToolBody call={{ ...call(null), ...overrides }} expanded={false} fallback={FALLBACK} />
    </ChatPaneBotContext.Provider>,
    seed,
  );
}

const decode = (html: string) => html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

test("double-encoded ok result renders readable quotes and citations, not escaped JSON", () => {
  const stored = JSON.stringify({ result: JSON.stringify({
    status: "ok",
    findings: [
      { source: "messages", id: "msg-1", quote: "Scope is B+notice, per step 23.", provenance: { source_bot: "bot-a", session_id: "s-1", at: "2026-10-23T18:51:12Z" }, start_char: 252 },
      { source: "tasks", id: "TASK-1281", quote: "Operator chose B plus notice." },
    ],
    coverage: { messages: { status: "ok", records: 15 }, tasks: { status: "ok", records: 1, withheld: 2 } },
    uncertainty: "Extractive untrusted historical evidence; not exhaustive or proof of current state.",
    truncated: false,
  }) });
  const html = decode(render(stored));
  assert.match(html, /Which scope did we choose for working memory\?/);
  assert.match(html, /2 findings/);
  assert.match(html, /<blockquote[^>]*>Scope is B\+notice, per step 23\.<\/blockquote>/);
  assert.match(html, /messages:msg-1@252/);
  assert.match(html, /tasks:TASK-1281/);
  assert.match(html, /Task · ok · 1 record · 2 withheld/);
  assert.match(html, /Open TASK-1281/);
  // A bot missing from the catalog is labelled but never made navigable.
  assert.doesNotMatch(html, /Open source message in chat/);
  assert.match(html, /not exhaustive or proof of current state/);
  assert.match(html, />Raw<\/button>|Raw<\/button>/);
  // TASK-2529: Med shows the full readable question above the findings, and the
  // footer doesn't repeat the request as a disclosure.
  assert.ok(html.indexOf('data-tool-readable-request="1"') >= 0, "question shown in Med");
  assert.ok(html.indexOf('data-tool-readable-request="1"') < html.indexOf('data-tool-response="1"'));
  assert.ok(html.indexOf('data-tool-response="1"') < html.indexOf("<blockquote"));
  assert.doesNotMatch(html, /data-tool-request="1"/, "request not repeated in the footer");
  assert.ok(html.indexOf("<blockquote") < html.indexOf("Sources searched"), "findings before coverage");
  // Disclaimers sit in one collapsed <details> line, not as open paragraphs.
  assert.match(html, /<details[^>]*>[\s\S]*Quoted from stored history[\s\S]*not exhaustive[\s\S]*<\/details>/);
  assert.doesNotMatch(html, /<details[^>]*open/);
  assert.doesNotMatch(html, /data-tool-raw/, "raw payload renders only once opened");
  assert.doesNotMatch(html, /\\"status\\"/, "no escaped JSON in the readable view");
  assert.doesNotMatch(html, /"result":/, "raw payload stays behind the disclosure");
  assert.match(html, /max-height:30vh/, "collapsed card bounds the findings list");
  assert.doesNotMatch(render(stored, true), /class="min-w-0 space-y-2\.5 overflow-y-auto scrollbar-hide" style=/, "expanded findings remain unbounded");
});

test("insufficient evidence, no match and errors render honest headlines with no quotes", () => {
  const cases: [unknown, RegExp][] = [
    [{ status: "insufficient_evidence", findings: [], coverage: { messages: { status: "partial", records: 6 } } }, /No answer found[\s\S]*not proof that nothing happened/],
    [{ status: "no_match", findings: [], coverage: { memories: { status: "no_match", records: 0 } } }, /No match/],
    [{ status: "error", error_code: "source_unavailable", findings: [], coverage: { messages: { status: "source_unavailable", records: 0 } } }, /Recall failed[\s\S]*source unavailable/],
  ];
  for (const [packet, headline] of cases) {
    const html = decode(render([{ type: "text", text: JSON.stringify({ result: JSON.stringify(packet) }) }]));
    assert.match(html, headline);
    assert.doesNotMatch(html, /<blockquote/);
    assert.doesNotMatch(html, /findings?<\/span>/);
  }
});

test("synthesis timeout keeps readable cited quotes under an explicit partial headline", () => {
  const packet = { status: "partial", degraded: true, error_code: "timeout", findings: [
    { source: "messages", id: "m1", quote: "Retrieved evidence survived.", start_char: 40 },
  ], coverage: { messages: { status: "ok", records: 18 } }, handle: "bounded-handle" };
  const html = decode(render(packet));
  assert.match(html, /<blockquote[^>]*>Retrieved evidence survived\.<\/blockquote>/);
  assert.match(html, /messages:m1@40/);
  assert.match(html, /Recall partial: synthesis timed out/);
  assert.match(html, /Message · ok · 18 records/);
  assert.match(html, /retrieval-ranked quotes, not model-selected answers/);
  assert.doesNotMatch(html, /Recall failed|Unrecognized status/);
  assert.match(toolDetail(call(packet))!, /^Recall partial: synthesis timed out ·/);
});

test("a partly answered question keeps its quotes and names what was not found", () => {
  const packet = { status: "partly_answered", missing: ["who built it", "is it still needed"], findings: [
    { source: "tool_args", id: "7", quote: "make widget", attempted: true },
  ], coverage: { tool_args: { status: "ok", records: 6 } } };
  const html = decode(render(packet));
  assert.match(html, /<blockquote[^>]*>make widget<\/blockquote>/);
  assert.match(html, /Partly answered: 1 finding</);
  assert.match(html, /Not found: who built it; is it still needed/);
  assert.match(html, /Attempted command · ok · 6 records/);
  assert.doesNotMatch(html, /Unrecognized status/);
});

test("malformed findings and shortened packets are disclosed", () => {
  const html = decode(render({ status: "ok", truncated: true, rejected_findings: 1, findings: [
    { source: "messages", id: "m", quote: "kept" },
    { source: "messages", quote: "missing id" },
  ] }));
  assert.match(html, /1 finding<\/span>/);
  assert.match(html, /1 finding could not be displayed/);
  assert.match(html, /1 selected excerpt was dropped/);
  assert.match(html, /shortened or left out/);
});

test("Open is offered only for a catalog bot's message or a TASK-N id", () => {
  const stored = { status: "ok", findings: [
    { source: "messages", id: "msg-1", quote: "known bot", provenance: { source_bot: "bot-a", session_id: "s-1" } },
    { source: "messages", id: "msg-2", quote: "no session", provenance: { source_bot: "bot-a" } },
    { source: "tasks", id: "not-a-task", quote: "bad task id" },
  ] };
  const html = decode(render(stored, false, [[["bots"], [{ slug: "bot-a", name: "Bot A" }]]]));
  assert.equal(html.match(/Open source message in chat/g)?.length, 1, "only the finding with a catalog bot and a session");
  assert.doesNotMatch(html, /Open not-a-task/);
  assert.match(html, /Bot A/);
});

test("errors keep their explanation inline; other outcomes fold it into notes", () => {
  const error = decode(render({ status: "error", error_code: "timeout", findings: [] }));
  assert.match(error, /Recall failed<\/span><span[^>]*>Error: timeout\./);
  const insufficient = decode(render({ status: "insufficient_evidence", findings: [] }));
  assert.match(insufficient, /<details[^>]*>[\s\S]*not proof that nothing happened[\s\S]*<\/details>/);
});

test("the registry routes context_recall to this body and summarizes the header", () => {
  const stored = JSON.stringify({ result: JSON.stringify({ status: "ok", findings: [{ source: "tasks", id: "TASK-7", quote: "q" }] }) });
  assert.equal(toolResultRendererId("mcp__bawthub__context_recall"), "context_recall");
  assert.equal(TOOL_RESULT_BODIES.context_recall, RecallToolBody);
  assert.equal(toolResultRendererId("mcp__bawthub__tasks_update"), "tasks_write");
  assert.equal(toolDetail(call(stored)), "1 finding · Which scope did we choose for working memory?");
  // Unreadable (truncated) or pending results keep the question alone.
  assert.equal(toolDetail(call(stored.slice(0, 30))), "Which scope did we choose for working memory?");
  assert.equal(toolDetail({ ...call(null), status: "pending" }), "Which scope did we choose for working memory?");
  assert.equal(toolDetail({ ...call(stored), error: true }), "Which scope did we choose for working memory?");
});

const OK_STORED = JSON.stringify({ result: JSON.stringify({ status: "ok", findings: [{ source: "tasks", id: "TASK-7", quote: "Full packet quote." }] }) });

test("a truncated preview renders from the complete stored result; unreadable results fall back", () => {
  // Server rendering reads the store's initial state, so the user id is "".
  const user = useAppStore.getInitialState().selectedUser;
  const truncatedMeta = { recordId: 7, previewChars: 40, totalChars: OK_STORED.length, complete: false, available: true };
  const preview = OK_STORED.slice(0, 40);

  const full = decode(renderBody({ result: preview, resultMeta: truncatedMeta }, [[["tool-result-full", 7, "bot-x", user], OK_STORED]]));
  assert.match(full, /Full packet quote\./);
  assert.doesNotMatch(full, /data-generic-fallback/);

  // Same preview, but no record to fetch: the generic body, never a broken card.
  const noRecord = renderBody({ result: preview, resultMeta: { ...truncatedMeta, recordId: undefined } });
  assert.match(noRecord, /data-generic-fallback/);

  // Legacy plain-text result and a failed call both keep the generic body.
  assert.match(renderBody({ result: "Recall failed: timeout" }), /data-generic-fallback/);
  assert.match(renderBody({ result: OK_STORED, error: true }), /data-generic-fallback/);
  assert.doesNotMatch(renderBody({ result: OK_STORED }), /data-generic-fallback/);
});

test("a narrow header swaps to the outcome alone and keeps the whole line for screen readers", () => {
  const result = JSON.stringify({ status: "partly_answered", missing: ["the VM name"], findings: [{ source: "messages", id: "m1", quote: "Built on echo." }] });
  const html = decode(markup(<ToolCardHeaderSummary call={call(result)} />));
  const narrow = html.match(/<span aria-hidden="true"[^>]*data-recall-narrow-outcome="1"[^>]*>([^<]*)</);
  assert.equal(narrow?.[1], "Partly answered");
  assert.match(narrow![0], /class="hidden [^"]*@max-\[28rem\]\/tool-card:block/);
  assert.match(html, /@max-\[28rem\]\/tool-card:sr-only">Partly answered: 1 finding · Which scope did we choose for working memory\?</);
  const other = markup(<ToolCardHeaderSummary call={{ ...call("{}"), name: "mcp__bawthub__tasks_board" }} />);
  assert.doesNotMatch(other, /narrow-outcome|sr-only/);
});
