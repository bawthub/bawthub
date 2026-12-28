import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ApprovalHistoryContent from "./ApprovalHistoryContent";
import type { ApprovalHistoryRow, ApprovalNotice } from "./approvalHistory";
import { handleApprovalResolved } from "../chat/unifiedApprovalHandlers";

const item: ApprovalNotice = {
  botId: "worker", title: "Approval needed: ops_run", body: "Restart the app",
  metadata: { type: "approval", requestId: "request-12345678" },
};
const row: ApprovalHistoryRow = {
  id: "request-12345678", bot_id: "worker", status: "approved",
  resolved_by_bot: "reviewer", tool_name: "ops_run",
  tool_arguments: { operation: "service.restart-app", args: { task_id: "TASK-123" } },
};
function markup(rows: ApprovalHistoryRow[]) {
  const client = new QueryClient();
  try {
    return renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(MemoryRouter, null,
        createElement(ApprovalHistoryContent, { item, rows, createdAt: new Date(Date.now() - 11 * 60_000).toISOString() }))));
  } finally { client.clear(); }
}

test("history renders decision, scoped context, requester and stable request suffix, not execution success", () => {
  const html = markup([row]);
  for (const text of ["Approved", "restart-app", "TASK-123", "worker", "12345678", "Approval history", "Decided by reviewer", ">11m<"]) {
    assert.ok(html.includes(text), text);
  }
  assert.doesNotMatch(html, /MEDIUM|Approval needed|succeeded|completed/);
});

test("a request its own bot took back says so, without the stored code", () => {
  const html = markup([{ ...row, status: "cancelled", resolved_by_bot: null, resolved_by: "requester:worker" }]);
  assert.match(html, /Withdrawn/);
  assert.match(html, /Taken back by the bot that asked/);
  assert.doesNotMatch(html, /requester:|Cancelled/);
});

test("a request nobody needs any more says so, not that someone decided it", () => {
  const html = markup([{ ...row, status: "cancelled", resolved_by_bot: null, resolved_by: "system:not-needed" }]);
  assert.match(html, /No longer needed/);
  assert.match(html, /Its task or chat was already over/);
  assert.doesNotMatch(html, /system:|Cancelled|Decided by/);
});

test("unknown history cannot look like a confirmed decision; pending fallback stays explicit", () => {
  assert.match(markup([]), /Status unavailable/);
  assert.match(markup([]), /Open to check current status/);
  assert.doesNotMatch(markup([]), /Approved|Approval history/);
  assert.match(markup([{ ...row, status: "pending" }]), /Pending · check request/);
});

test("canonical approval_resolved wakes the existing notification refresh path", (t) => {
  const win = new EventTarget();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: win, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  let refreshed = 0;
  win.addEventListener("notifications:refresh", () => { refreshed += 1; });
  handleApprovalResolved({ _type: "approval_resolved", bot_id: "worker", user_id: "operator", request_id: row.id, status: "approved", ts: 123 });
  assert.equal(refreshed, 1);
});
