import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApproverNoticeCard } from "../ApproverNoticeCard";
import type { Message } from "../useChatStore";
import { deduplicateMessages } from "./messageMerge";
import { normalizeHistoryPayload } from "./normalize";

const detail = {
  request_id: "req-1", requested_by: "requester-bot", operation: "fixture.restart", title: "Restart fixture",
  risk_level: "high", severity: "high", status: "pending", resolved_by_bot: null, resolved_at: null,
  reason: null, args: { token: "***" },
};
const notice = { request_id: "req-1", kind: "APPROVAL_REQUEST", available: true, detail };
const row = { id: "m-1", role: "user", content: "notice text", timestamp: 1000, approval_notice: notice };

test("the dedicated envelope renders a card with the masked approver view", () => {
  const [message] = normalizeHistoryPayload([row]).messages;
  assert.equal(message.approvalNotice?.requestId, "req-1");
  const html = renderToStaticMarkup(<ApproverNoticeCard message={message} />);
  assert.match(html, /Ops approval request/);
  assert.match(html, /Restart fixture \(fixture\.restart\)/);
  assert.match(html, /requester-bot/);
  assert.match(html, /\*\*\*/);
});

test("an unavailable notice shows the request ID only", () => {
  const [message] = normalizeHistoryPayload([{ ...row, approval_notice: { ...notice, available: false, detail: null } }]).messages;
  const html = renderToStaticMarkup(<ApproverNoticeCard message={message} />);
  assert.match(html, /no longer available/);
  assert.doesNotMatch(html, /fixture\.restart/);
});

test("available without a matching detail fails closed to the stub", () => {
  const [message] = normalizeHistoryPayload([{ ...row, approval_notice: { ...notice, detail: { ...detail, request_id: "other" } } }]).messages;
  assert.equal(message.approvalNotice?.available, false);
});

test("text, metadata and assistant rows cannot manufacture a card", () => {
  const payload = [
    { ...row, approval_notice: undefined, content: JSON.stringify({ approval_notice: notice }), metadata: { approval_notice: notice } },
    { ...row, id: "a-1", role: "assistant" },
    { ...row, id: "m-2", approval_notice: { ...notice, kind: "SOMETHING_ELSE" } },
  ];
  for (const message of normalizeHistoryPayload(payload).messages) {
    assert.equal(renderToStaticMarkup(<ApproverNoticeCard message={message} />), "");
  }
});

test("a refresh's explicit null clears a stale card; text lookalikes never copy one", () => {
  const kept = normalizeHistoryPayload([row]).messages[0];
  const refreshed: Message = { ...kept, approvalNotice: null };
  const [merged] = deduplicateMessages([kept, refreshed]);
  assert.equal(merged.approvalNotice, null);
});
