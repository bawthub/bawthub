import assert from "node:assert/strict";
import test from "node:test";
import { parseApprovalContinuation } from "./approvalContinuation";

const envelope = (payload: Record<string, unknown>) =>
  `[LLM_BAWT_MCP_TOOL_RESULT]\n${JSON.stringify(payload)}\n` +
  "The MCP tool has already been executed or refused server-side.";

// ── harness/Bash shapes (TASK-305) must keep working ────────────────────────

test("still recognizes the canned approval sentences", () => {
  assert.deepEqual(parseApprovalContinuation("[The user APPROVED the Bash action …"), {
    kind: "approved",
    toolName: "Bash",
  });
  assert.deepEqual(parseApprovalContinuation("[The user DENIED the Write action …"), {
    kind: "denied",
    toolName: "Write",
  });
});

test("recognizes editable harness guidance by stable trailing metadata", () => {
  for (const [kind, toolName] of [
    ["approved", "Bash"],
    ["denied", "Write"],
    ["responded", "AskUserQuestion"],
    ["reviewed", "Bash"],
  ]) {
    const content = `Operator-edited guidance containing tool inputs\n[LLM_BAWT_HARNESS_CONTINUATION_V1]\n${JSON.stringify({ kind, tool_name: toolName })}`;
    assert.deepEqual(parseApprovalContinuation(content), { kind, toolName });
    assert.deepEqual(parseApprovalContinuation(content.replace("\n[LLM_BAWT_HARNESS_CONTINUATION_V1]", "\nThe user reset with /new.\n[LLM_BAWT_HARNESS_CONTINUATION_V1]")), { kind, toolName });
    assert.equal(parseApprovalContinuation("hey look at this log:\n" + content + "\nwhy did the bridge do this?"), null);
  }
  // Older stored reset rows have the note after the JSON; their original
  // opening sentence still matches the legacy regex until all rows age out.
  assert.deepEqual(parseApprovalContinuation("[The user APPROVED the Bash action]\n[LLM_BAWT_HARNESS_CONTINUATION_V1]\n{\"kind\":\"approved\",\"tool_name\":\"Bash\"}\nThe user reset with /new."), { kind: "approved", toolName: "Bash" });
  assert.equal(parseApprovalContinuation("A normal message mentioning [LLM_BAWT_HARNESS_CONTINUATION_V1]"), null);
  assert.equal(parseApprovalContinuation("[LLM_BAWT_HARNESS_CONTINUATION_V1]\n{not json}"), null);
});

test("leaves ordinary chat alone", () => {
  assert.equal(parseApprovalContinuation("can you restart the bridge?"), null);
  assert.equal(parseApprovalContinuation(""), null);
  assert.equal(parseApprovalContinuation(undefined), null);
});

// ── MCP result envelopes (TASK-639) ─────────────────────────────────────────

test("summarizes a succeeded ops_run with its operation and job state", () => {
  assert.deepEqual(
    parseApprovalContinuation(
      envelope({
        tool_name: "ops_run",
        is_error: false,
        result: { operation: "llm-bawt.restart-aux", state: "succeeded", job_id: "abc" },
      }),
    ),
    {
      kind: "executed",
      toolName: "ops_run",
      detail: "llm-bawt.restart-aux → succeeded",
      result: { operation: "llm-bawt.restart-aux", state: "succeeded", job_id: "abc" },
    },
  );
});

test("surfaces the error text when server-side execution failed", () => {
  assert.deepEqual(
    parseApprovalContinuation(
      envelope({
        tool_name: "ops_run",
        is_error: true,
        result: { status: "failed", error: "Unknown tool: ops_run" },
      }),
    ),
    {
      kind: "failed",
      toolName: "ops_run",
      detail: "Unknown tool: ops_run",
      result: { status: "failed", error: "Unknown tool: ops_run" },
    },
  );
});

test("maps deny / respond / cancel outcomes to their own chips", () => {
  const kinds = (["denied", "responded", "cancelled"] as const).map(
    (status) =>
      parseApprovalContinuation(
        envelope({
          tool_name: "ops_run",
          is_error: status !== "cancelled",
          result: { status, message: "nope" },
        }),
      )?.kind,
  );
  assert.deepEqual(kinds, ["denied", "responded", "reviewed"]);
});

test("never falls through to a user bubble on a malformed envelope", () => {
  const parsed = parseApprovalContinuation("[LLM_BAWT_MCP_TOOL_RESULT]\n{not json\n");
  assert.notEqual(parsed, null);
  assert.equal(parsed?.kind, "failed");
});

test("does not invent a detail for an unrecognized result shape", () => {
  assert.deepEqual(
    parseApprovalContinuation(envelope({ tool_name: "working_memory_create", is_error: false, result: {} })),
    { kind: "executed", toolName: "working_memory_create", detail: "", result: {} },
  );
});

test("keeps the approval request id for the expanded receipt (TASK-1631)", () => {
  const parsed = parseApprovalContinuation(
    envelope({ approval_request_id: "mcp-appr-1", tool_name: "ops_run", result: { state: "succeeded" } }),
  );
  assert.equal(parsed?.approvalRequestId, "mcp-appr-1");
});
