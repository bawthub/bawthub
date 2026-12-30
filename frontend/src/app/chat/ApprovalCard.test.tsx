import { mountTest } from "@/lib/testing/mountTest";
import { until } from "@/lib/testing/until";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const notices: string[] = [];
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot: null }) } });
mock.module("@/lib/bots/useBotColors", { namedExports: { useBotColors: () => ({}) } });
mock.module("@/lib/notifications/notify", { namedExports: { notify: {
  info: (text: string) => { notices.push(text); }, success: () => {}, error: () => {}, warning: () => {},
} } });

let ApprovalCard: typeof import("./ApprovalCard").ApprovalCard;
let useChatStore: typeof import("./useChatStore").useChatStore;
before(async () => {
  ({ ApprovalCard } = await import("./ApprovalCard"));
  ({ useChatStore } = await import("./useChatStore"));
});

/** A waiting approval's card, and a way to press one of its decisions. */
async function waiting(props: Partial<React.ComponentProps<typeof ApprovalCard>> = {}) {
  notices.length = 0;
  useChatStore.getState().setPendingApproval("sample", {
    requestId: "req-1", toolName: "Bash", arguments: { command: "make thing" }, subject: "make thing", label: "", prompt: "",
    severity: "high", policyId: null, turnId: "turn-1", receivedAt: Date.now(),
  });
  const { host } = await mountTest(<ApprovalCard botId="sample" requestId="req-1" {...props} />);
  return async (label: RegExp) => {
    const button = [...host.querySelectorAll("button")].find((each) => label.test(each.textContent!.trim()));
    assert.ok(button);
    await act(async () => button.click());
  };
}
const isWaiting = () => Boolean(useChatStore.getState().pendingApprovalsByBot.sample?.["req-1"]);

test("approving asks the server to carry on the turn, and the page starts none of its own", async (t) => {
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init?.body)) });
    return Response.json({ ok: true, status: "approved", continuation_prompt: "go on", parent_turn_id: "turn-1" });
  });
  const press = await waiting();
  await press(/^approve/i);
  await until(() => !isWaiting());
  assert.deepEqual(sent.map(({ url }) => url), ["/api/chat/approvals/req-1/resolve"]);
  assert.equal(sent[0].body.decision, "approve");
  assert.equal(sent[0].body.dispatch_continuation, true);
  assert.deepEqual(notices, []);
});

test("a decision that came too late says what was already decided", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, status: "approved", already_resolved: true }));
  let closed = 0;
  const press = await waiting({ onResolved: () => { closed++; } });
  await press(/^deny/i);
  await until(() => notices.length > 0);
  assert.deepEqual(notices, ["Already resolved (approved); no new decision was made."]);
  assert.equal(closed, 1);
  assert.equal(isWaiting(), false);
});

test("a decision that fails to send is taken back, and the card stays", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  const deciding: boolean[] = [];
  const press = await waiting({ onDeciding: (value) => { deciding.push(value); } });
  await press(/^deny/i);
  await until(() => deciding.length > 1);
  assert.deepEqual(deciding, [true, false]);
  assert.equal(isWaiting(), true);
});

for (const isAdmin of [true, false]) {
  test(`a provider key change ${isAdmin ? "offers an admin Approve" : "tells anyone else to ask an admin"}`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => Response.json({ isAdmin }));
    useChatStore.getState().setPendingApproval("sample", {
      requestId: "req-2", toolName: "mcp__bawthub__provider_key", arguments: {}, subject: "provider_key", label: "",
      prompt: "Remove the Sample API key?", severity: "high", policyId: null, turnId: "turn-1", receivedAt: Date.now(),
    });
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const { host } = await mountTest(<QueryClientProvider client={client}><ApprovalCard botId="sample" requestId="req-2" /></QueryClientProvider>);
    const offers = (label: RegExp) => [...host.querySelectorAll("button")].some((each) => label.test(each.textContent!.trim()));
    await until(() => host.textContent!.includes("Only an admin can change API keys. Ask one to do it.") === !isAdmin);
    assert.equal(offers(/^approve/i), isAdmin);
    assert.ok(offers(/^deny/i));
  });
}
