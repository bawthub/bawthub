import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { useInterruptTimeline } from "./useInterruptTimeline";
import type { Message } from "./useChatStore";
import type { ChatAuthorPresentationState } from "./messageAuthor";
import type { MessageStreamPhases } from "./useMessageStreamState";
import { staticMarkup } from "./toolResults/testRender";

// Shape of a stored row (TASK-2716): an MCP approval result written mid-turn as
// an anchored interrupt and attributed to bot/system.
const envelope = [
  "[LLM_BAWT_MCP_TOOL_RESULT]",
  JSON.stringify({ approval_request_id: "mcp-appr-example", frame_version: 2, is_error: false,
    kind: "mcp_tool_result", tool_name: "ops_run",
    result: { operation: "example.reconcile", state: "succeeded", env: ["A", "B"] } }),
  "The MCP tool has already been executed or refused server-side. Do not retry or re-issue the tool.",
  "[/LLM_BAWT_MCP_TOOL_RESULT_V2]",
].join("\n");

const messages = [
  { id: "src", role: "user", content: "go", timestamp: 1 },
  { id: "reply", role: "assistant", content: "ok", timestamp: 2, replyToMessageId: "src" },
  { id: "cont", role: "user", content: envelope, timestamp: 3, author: "bot/system",
    interruptSourceMessageId: "src", interruptContentOffset: 0 },
] as unknown as Message[];

function Harness() {
  const { interruptsBySourceMessageId, renderInterrupt } = useInterruptTimeline({
    messages, streamPhases: {} as MessageStreamPhases,
    presentationState: {} as ChatAuthorPresentationState,
    selectedUser: "user", selectedBot: "bot", onDelete: () => {}, onOpenLightbox: () => {},
  });
  return <>{(interruptsBySourceMessageId.src ?? []).map((i) => renderInterrupt(i))}</>;
}

test("bot/system MCP result interrupt renders the continuation card, not raw JSON", () => {
  const html = staticMarkup(<Harness />);
  assert.match(html, /example\.reconcile/);
  assert.doesNotMatch(html, /LLM_BAWT_MCP_TOOL_RESULT|approval_request_id|SYSTEM/);
});
