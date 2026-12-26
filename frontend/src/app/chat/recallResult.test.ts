import assert from "node:assert/strict";
import test from "node:test";
import {
  coverageTone,
  isRecallToolName,
  parseRecallRequest,
  parseRecallResult,
  recallNarrowOutcome,
  recallStatusSummary,
} from "./recallResult";

// Shapes copied from stored tool_call_records rows (TASK-1519).
const OK_PACKET = {
  status: "ok",
  findings: [{
    source: "messages",
    id: "890e750c-cc56-4365-b660-f9aa4b013a58",
    quote: "Scope is B+notice, per step 23.",
    provenance: { source_bot: "bot-a", session_id: "6d688722-d33c-5b64-8124-7e9bf6632b33", at: "2026-10-23T18:51:12.869952Z" },
    start_char: 252,
  }],
  uncertainty: "Extractive untrusted historical evidence; not exhaustive or proof of current state.",
  rejected_findings: 0,
  coverage: {
    messages: { status: "ok", records: 15, head_fallbacks: 0 },
    memories: { status: "ok", records: 1, head_fallbacks: 0 },
  },
  scope: "Public searchable history for trusted user; caller memories; shared tasks exclude responses; tool metadata only.",
  bounded: true,
  truncated: true,
  handle: "jBmMuiPGTRhi_nnsvencOZL-r9aj649CdxCWol_faA0",
  metrics: { elapsed_ms: 3879 },
};

/** The MCP server's `{"result": "<json string>"}` envelope, as stored. */
const doubleEncoded = (packet: unknown) => JSON.stringify({ result: JSON.stringify(packet) });

test("recognizes context_recall under any MCP server namespace or bare (Codex), only", () => {
  assert.equal(isRecallToolName("mcp__bawthub__context_recall"), true);
  assert.equal(isRecallToolName("mcp__other__context_recall"), true);
  assert.equal(isRecallToolName("context_recall"), true, "Codex records MCP tools bare (TASK-1984)");
  assert.equal(isRecallToolName("ContextRecall"), false);
  assert.equal(isRecallToolName("mcp__bawthub__messages_find"), false);
});

test("decodes the stored double-encoded result with provenance and a citation", () => {
  const packet = parseRecallResult(doubleEncoded(OK_PACKET));
  assert.ok(packet);
  assert.equal(packet.status, "ok");
  assert.equal(packet.findings.length, 1);
  const [finding] = packet.findings;
  assert.equal(finding.quote, "Scope is B+notice, per step 23.");
  assert.equal(finding.sourceBot, "bot-a");
  assert.equal(finding.sessionId, "6d688722-d33c-5b64-8124-7e9bf6632b33");
  assert.equal(finding.at, "2026-10-23T18:51:12.869952Z");
  assert.equal(finding.citation, "messages:890e750c-cc56-4365-b660-f9aa4b013a58@252");
  assert.deepEqual(packet.coverage.map((item) => [item.source, item.status, item.records]), [["messages", "ok", 15], ["memories", "ok", 1]]);
  assert.equal(packet.truncated, true);
  assert.equal(packet.elapsedMs, 3879);
  assert.equal(recallStatusSummary(packet).tone, "success");
});

test("decodes SDK content blocks, parsed objects and nested wrappers alike", () => {
  const blocks = [{ type: "text", text: doubleEncoded(OK_PACKET) }];
  for (const raw of [blocks, { content: blocks }, { result: OK_PACKET }, OK_PACKET, JSON.stringify(OK_PACKET)]) {
    assert.equal(parseRecallResult(raw)?.findings.length, 1);
  }
});

test("insufficient_evidence and no_match never read as success", () => {
  const insufficient = parseRecallResult(doubleEncoded({
    status: "insufficient_evidence", findings: [],
    coverage: { messages: { status: "partial", records: 6 } },
  }));
  assert.ok(insufficient);
  const summary = recallStatusSummary(insufficient);
  assert.equal(summary.tone, "warning");
  assert.match(summary.detail, /not proof that nothing happened/);
  assert.equal(coverageTone(insufficient.coverage[0].status), "warning");

  const noMatch = parseRecallResult(doubleEncoded({ status: "no_match", findings: [], coverage: { memories: { status: "no_match", records: 0 } } }));
  assert.equal(recallStatusSummary(noMatch!).tone, "neutral");
});

test("timeout partial preserves citations and is a warning, not a failure or success", () => {
  const packet = parseRecallResult(doubleEncoded({ ...OK_PACKET, status: "partial", degraded: true, error_code: "timeout" }));
  assert.ok(packet);
  assert.equal(packet.status, "partial");
  assert.equal(packet.findings[0].citation, "messages:890e750c-cc56-4365-b660-f9aa4b013a58@252");
  assert.equal(packet.handle, OK_PACKET.handle);
  assert.equal(recallStatusSummary(packet).tone, "warning");
  assert.equal(recallStatusSummary(packet).label, "Recall partial: synthesis timed out");
  assert.match(recallStatusSummary(packet).detail, /retrieval-ranked quotes, not model-selected answers/);
  assert.equal(coverageTone(packet.coverage[0].status), "success", "retrieval itself succeeded");
});

test("errors and unavailable sources are shown as failures", () => {
  const packet = parseRecallResult(doubleEncoded({
    status: "error", error_code: "source_unavailable", findings: [], handle: null,
    coverage: { messages: { status: "source_unavailable", records: 0 } },
  }));
  assert.ok(packet);
  assert.equal(packet.errorCode, "source_unavailable");
  assert.equal(packet.handle, undefined);
  const summary = recallStatusSummary(packet);
  assert.equal(summary.tone, "danger");
  assert.match(summary.detail, /source unavailable/);
  assert.equal(coverageTone("source_unavailable"), "danger");
  assert.equal(coverageTone("unavailable"), "danger");
});

test("ok with no displayable findings is a warning, and malformed findings are counted", () => {
  const packet = parseRecallResult({ status: "ok", findings: [{ source: "messages", quote: "no id" }, "junk"] });
  assert.ok(packet);
  assert.equal(packet.findings.length, 0);
  assert.equal(packet.malformedFindings, 2);
  assert.equal(recallStatusSummary(packet).tone, "warning");
});

test("unknown statuses are surfaced verbatim, not mapped to success", () => {
  const packet = parseRecallResult({ status: "searching", findings: [] });
  assert.equal(packet?.status, "unknown");
  assert.match(recallStatusSummary(packet!).label, /searching/);
});

test("truncated previews, legacy text and unrelated JSON are not packets", () => {
  const preview = doubleEncoded(OK_PACKET).slice(0, 120);
  for (const raw of [preview, "Recall failed: timeout", { result: "plain text" }, { status: "ok" }, null, 42]) {
    assert.equal(parseRecallResult(raw), null);
  }
});

test("a packet cut by the result cap is not shown as the whole answer", () => {
  const cut = `${JSON.stringify(OK_PACKET).slice(0, -20)}\n[... truncated: 20 more characters not shown.]`;
  assert.equal(parseRecallResult(cut), null);
  assert.equal(parseRecallResult([{ type: "text", text: cut }]), null);
});

test("reads the request envelope, flat args and JSON-string args", () => {
  const envelope = { request: { query: "Which scope did we choose?", sources: ["messages"], task_ids: ["TASK-1"], handle: null, output_tokens: 1300 } };
  assert.deepEqual(parseRecallRequest(envelope), {
    query: "Which scope did we choose?", sources: ["messages"], taskIds: ["TASK-1"], handle: undefined, outputTokens: 1300,
  });
  assert.equal(parseRecallRequest({ query: "flat" })?.query, "flat");
  assert.equal(parseRecallRequest(JSON.stringify(envelope))?.query, "Which scope did we choose?");
  assert.equal(parseRecallRequest({ request: { handle: "h" } })?.handle, "h");
  assert.equal(parseRecallRequest({ unrelated: 1 }), null);
});

test("a narrow card shows the outcome alone, whole, for every status", () => {
  const outcome = (packet: Record<string, unknown>, status = "completed") =>
    recallNarrowOutcome({ status, arguments: { request: { query: "Which VM?" } }, result: doubleEncoded(packet) });
  assert.equal(outcome({ ...OK_PACKET, status: "partly_answered", missing: ["the VM name"] }), "Partly answered");
  assert.equal(outcome(OK_PACKET), "1 finding");
  assert.equal(outcome({ status: "partial", error_code: "timeout", findings: [] }), "Recall partial");
  assert.equal(outcome({ status: "no_match", findings: [] }), "No match");
  assert.equal(outcome(OK_PACKET, "running"), null);
});
