import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { CoverageChips, EvidenceListBody } from "./RecallEvidence";
import RecallFindingCard from "./RecallFindingCard";
import { RecallResultView } from "./RecallToolBody";
import { ChatPaneBotContext } from "./chatPaneBot";
import { useAppStore } from "@/lib/useAppStore";
import { parseRecallResult, type RecallCoverage } from "./recallResult";
import { recordTaskRef, speakerParty, taskRef } from "./recallRecordRefs";
import { EVIDENCE_UNAVAILABLE, parseEvidencePage, parseEvidenceSummary, recallEvidenceUrl } from "./recallEvidenceApi";
import { evidenceListState, type EvidenceListState } from "./recallEvidenceQueries";
import type { ToolActivityCall } from "./activity/agentActivity";

const HANDLE = "handle-0123456789abcdef";

function render(node: React.ReactNode, client: QueryClient): string {
  const html = renderToStaticMarkup(
    <React.StrictMode>
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ChatPaneBotContext.Provider value="bot-x">{node}</ChatPaneBotContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>
    </React.StrictMode>,
  );
  return html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
}

const markup = (node: React.ReactNode) => {
  const client = new QueryClient();
  try { return render(node, client); } finally { client.clear(); }
};

test("speakers and task part ids", () => {
  assert.deepEqual(speakerParty("bot:codex", "vex"), { kind: "bot", slug: "codex" });
  assert.deepEqual(speakerParty("assistant", "vex"), { kind: "bot", slug: "vex" });
  assert.deepEqual(speakerParty("user", "vex"), { kind: "role", label: "User" });
  assert.equal(speakerParty(undefined, "vex"), null);
  assert.equal(taskRef("TASK-1281#review:abc"), "TASK-1281");
  assert.equal(taskRef("not-a-task"), null);
});

const COVERAGE: RecallCoverage[] = [
  { source: "messages", status: "partial", records: 6, withheld: 1 },
  { source: "memories", status: "no_match", records: 0 },
];

test("with a handle every coverage chip is a closed button; without one they stay labels", () => {
  const html = markup(<CoverageChips coverage={COVERAGE} handle={HANDLE} />);
  assert.equal((html.match(/<button[^>]*aria-expanded="false"/g) ?? []).length, 2, "zero-record sources open too");
  assert.match(html, /Message · partial · 6 records · 1 withheld/);
  assert.doesNotMatch(html, /records read/, "nothing is fetched until a chip is opened");
  const counts = markup(<CoverageChips coverage={COVERAGE} />);
  assert.equal((counts.match(/<li/g) ?? []).length, 2);
  assert.doesNotMatch(counts, /<button|aria-expanded/);
});

const MESSAGES_PAGE = {
  source: "messages", coverage: { status: "ok", records: 3 }, recorded: 4, withheld_now: 1, total: 3,
  offset: 0, limit: 2, omitted: 0,
  entries: [
    { source: "messages", id: "m1", source_bot: "bot-a", session_id: "s1", at: "2026-10-26T12:00:00Z",
      speaker: "user", admitted: true, cited: true, available: true, snippet: "We picked option B.", more: true },
    { source: "messages", id: "m2", source_bot: "bot-a", session_id: "s1", at: "2026-10-26T12:01:00Z",
      speaker: "bot:bot-b", admitted: true, cited: false, available: false },
  ],
};

function body(state: EvidenceListState, more = false): string {
  return markup(<EvidenceListBody state={state} ready unavailable={false} hasMore={more} loadingMore={false}
    moreFailed={false} onMore={() => {}} onRetry={() => {}} />);
}

test("the URL goes through the user-bound chat proxy; summary omits paging", () => {
  const list = new URL(recallEvidenceUrl({ handle: HANDLE, botId: "bot-x", userId: "u", source: "tasks", offset: 20 }), "http://x");
  assert.equal(list.pathname, "/api/chat/proxy/v1/recall/evidence");
  assert.deepEqual(Object.fromEntries(list.searchParams), { handle: HANDLE, bot_id: "bot-x", user_id: "u", source: "tasks", offset: "20", limit: "20" });
  const summary = new URL(recallEvidenceUrl({ handle: HANDLE, botId: "bot-x", userId: "u" }), "http://x");
  assert.deepEqual([...summary.searchParams.keys()], ["handle", "bot_id", "user_id"]);
});

test("pages and summaries parse defensively", () => {
  const parsed = parseEvidencePage(MESSAGES_PAGE);
  assert.equal(parsed.withheldNow, 1);
  assert.deepEqual(parsed.entries.map((entry) => [entry.id, entry.available, entry.cited]), [["m1", true, true], ["m2", false, false]]);
  assert.throws(() => parseEvidencePage({ source: "messages" }), /Invalid record list/);
  const summary = parseEvidenceSummary({ sources: { tasks: { recorded: 2, withheld_now: 1 } },
    cited: [{ source: "tasks", id: "TASK-9", speaker: null }, { id: "no-source" }], omitted: 0 });
  assert.deepEqual(summary.sources, { tasks: { recorded: 2, withheldNow: 1 } });
  assert.equal(summary.cited.length, 1);
});

test("an opened list shows bot, time, snippet, Open, unavailable rows and the withheld count", () => {
  const html = body(evidenceListState([parseEvidencePage(MESSAGES_PAGE)], null, false), true);
  assert.match(html, /3 records read · 1 withheld/);
  assert.match(html, /We picked option B\./);
  assert.match(html, /User<\/span>[\s\S]*in[\s\S]*bot-a/, "speaker and whose conversation");
  assert.match(html, /quoted/);
  assert.match(html, /<time dateTime="2026-10-26T12:00:00Z"/);
  assert.match(html, /No longer available to this bot\./);
  assert.match(html, /Show more \(1 left\)/);
  assert.doesNotMatch(html, /bot:bot-b/, "speaker ids are never printed raw");
});

test("failed and changed lists show none of their rows; loading shows a spinner line", () => {
  const unavailable = markup(<EvidenceListBody state={{ kind: "failed" }} ready unavailable hasMore={false} loadingMore={false}
    moreFailed={false} onMore={() => {}} onRetry={() => {}} />);
  assert.match(unavailable, new RegExp(EVIDENCE_UNAVAILABLE.replace(/[()]/g, "\\$&")));
  assert.match(body({ kind: "failed" }), /Couldn't load the record list\.[\s\S]*Retry/);
  for (const state of [{ kind: "changed" }, { kind: "empty" }] as EvidenceListState[]) {
    const html = body(state, true);
    assert.match(html, /Loading records/);
    assert.doesNotMatch(html, /We picked option B|withheld|Show more/);
  }
});

test("task rows use TaskTag and open the task for part ids", () => {
  const tasks = { source: "tasks", recorded: 1, withheld_now: 0, total: 1, offset: 0, limit: 20, omitted: 0,
    entries: [{ source: "tasks", id: "TASK-1281#review:abc", admitted: true, cited: false, available: true,
      title: "Recall drill-down", status: "REVIEW", snippet: "Recall drill-down", more: false }] };
  const html = body(evidenceListState([parseEvidencePage(tasks)], null, false));
  assert.match(html, /data-task-tag=""[^>]*>TASK-1281</);
  assert.match(html, /review:abc/);
  assert.match(html, /Open TASK-1281/);
});

test("each recall card reads speakers under its own view key; another key's speakers never show", () => {
  const packet = parseRecallResult({ status: "ok", handle: HANDLE, findings: [
    { source: "messages", id: "m1", quote: "We picked option B.", provenance: { source_bot: "bot-a", session_id: "s1" } },
  ], coverage: { messages: { status: "ok", records: 1 } } });
  assert.ok(packet?.handle);
  const call = { key: "k", name: "mcp__bawthub__context_recall", turnId: "t", messageId: "m", index: 1, iteration: 1,
    createdAt: "2026-10-26T22:00:00Z", status: "completed", arguments: {}, result: null } as ToolActivityCall;
  const client = new QueryClient();
  // A summary another view read: same handle, bot and user, another view.
  const user = useAppStore.getInitialState().selectedUser ?? "";
  client.setQueryData(["recall-evidence-summary", HANDLE, "bot-x", user, "view-elsewhere"],
    parseEvidenceSummary({ sources: {}, cited: [{ source: "messages", id: "m1", speaker: "user", source_bot: "bot-a" }], omitted: 0 }));
  try {
    const view = <RecallResultView call={call} request={null} packet={packet} expanded={false} />;
    const html = render(<>{view}{view}</>, client);
    const keys = client.getQueryCache().getAll().map((query) => query.queryKey)
      .filter((key) => key[0] === "recall-evidence-summary" && key[4] !== "view-elsewhere");
    assert.equal(keys.length, 2, "one summary read per mounted card");
    assert.notDeepEqual(keys[0], keys[1], "never shared between cards");
    assert.ok(keys.every((key) => key[1] === HANDLE && key[2] === "bot-x" && key[3] === user));
    assert.match(html, /We picked option B\./);
    assert.doesNotMatch(html, /<figcaption[\s\S]*User[\s\S]*<\/figcaption>/, "no speaker this card did not read");
  } finally {
    client.clear();
  }
});

test("findings show the speaker this card read, then whose conversation", () => {
  const packet = parseRecallResult({ status: "ok", handle: HANDLE, findings: [
    { source: "messages", id: "m1", quote: "We picked option B.", provenance: { source_bot: "bot-a", session_id: "s1" } },
  ] });
  assert.ok(packet);
  const html = markup(<RecallFindingCard finding={packet.findings[0]} expanded={false} speaker="user" />);
  assert.match(html, /<figcaption[\s\S]*User[\s\S]*in[\s\S]*bot-a[\s\S]*<\/figcaption>/);
});

test("findings show their bot and open their task", () => {
  const packet = parseRecallResult({ status: "ok", findings: [
    { source: "messages", id: "m1", quote: "We picked option B.", provenance: { source_bot: "bot-a", session_id: "s1" } },
    { source: "tasks", id: "TASK-1281#review:abc", quote: "Approved." },
  ] });
  assert.ok(packet);
  const message = markup(<RecallFindingCard finding={packet.findings[0]} expanded={false} />);
  assert.match(message, /<figcaption[\s\S]*bot-a[\s\S]*<\/figcaption>/);
  assert.doesNotMatch(message, /<figcaption[\s\S]*User[\s\S]*<\/figcaption>/, "no speaker without a read");
  const task = markup(<RecallFindingCard finding={packet.findings[1]} expanded={false} />);
  assert.match(task, /Open TASK-1281/);
});

test("task_details records are task-backed: TaskTag and Open", () => {
  assert.equal(recordTaskRef("task_details", "TASK-77#step:2"), "TASK-77");
  assert.equal(recordTaskRef("tasks", "TASK-77"), "TASK-77");
  assert.equal(recordTaskRef("messages", "TASK-77"), null, "other sources never open a task");
  const page = { source: "task_details", recorded: 1, withheld_now: 0, total: 1, offset: 0, limit: 20, omitted: 0,
    entries: [{ source: "task_details", id: "TASK-1281#step:3", admitted: true, cited: false, available: true,
      title: "Recall drill-down", status: "REVIEW", snippet: "Step 3 output", more: false }] };
  const html = body(evidenceListState([parseEvidencePage(page)], null, false));
  assert.match(html, /data-task-tag=""[^>]*>TASK-1281</);
  assert.match(html, /step:3/);
  assert.match(html, /Open TASK-1281/);
  const packet = parseRecallResult({ status: "ok", findings: [
    { source: "task_details", id: "TASK-1281#review:abc", quote: "Approved." },
  ] });
  assert.ok(packet);
  assert.match(markup(<RecallFindingCard finding={packet.findings[0]} expanded={false} />), /Open TASK-1281/);
});
