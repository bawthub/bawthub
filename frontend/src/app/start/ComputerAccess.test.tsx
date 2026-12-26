import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emitAppEvent } from "@/lib/appEvents";

const window = new Window({ url: "http://localhost/start" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

async function mount(canManage: boolean, onAllowed: () => void, puts: unknown[], inChat?: React.ReactNode) {
  notifyManager.setScheduler(queueMicrotask);
  const { createRoot } = await import("react-dom/client");
  const { default: ComputerAccess } = await import("./ComputerAccess");
  let allowed = false;
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/v1/setup/first-run")) return Response.json({ started: null, facts: { account: "casey" } });
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as { allowed: boolean };
      puts.push(body);
      allowed = body.allowed;
    }
    if (url === "/api/chat/bots") return Response.json({ data: [] });
    return Response.json({ allowed, canManage });
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  return {
    fetcher, host,
    show: () => act(async () => root.render(<QueryClientProvider client={client}>{inChat ?? <ComputerAccess inChat onAllowed={onAllowed} />}</QueryClientProvider>)),
    button: (label: string) => [...host.querySelectorAll("button")].find((el) => el.textContent === label),
    close: async () => { await act(async () => root.unmount()); client.clear(); host.remove(); },
  };
}

test("nothing changes until an admin presses, and the bot hears only a yes given here", async (t) => {
  const puts: unknown[] = [];
  let told = 0;
  const view = await mount(true, () => { told += 1; }, puts);
  t.mock.method(globalThis, "fetch", view.fetcher);
  try {
    await view.show();
    assert.match(view.host.textContent ?? "", /same rights as casey, the account that installed BawtHub/);
    await act(async () => view.button("Not now")!.click());
    assert.match(view.host.textContent ?? "", /That task waits/);
    assert.deepEqual([puts.length, told], [0, 0]);
    await act(async () => view.button("Let my bots use this computer")!.click());
    assert.deepEqual([puts, told], [[{ allowed: true }], 1]);
    await act(async () => view.button("Turn off")!.click());
    assert.deepEqual([puts.length, told], [2, 1]);
    // Allowed in another window: this one shows it and sends nothing.
    await act(async () => { emitAppEvent("app:computer-access-changed", { access: { allowed: true } }); });
    assert.ok(view.button("Turn off"));
    assert.equal(told, 1);
  } finally { await view.close(); }
});

test("someone who isn't an admin is told so and has nothing to press", async (t) => {
  const view = await mount(false, () => assert.fail("not theirs to allow"), []);
  t.mock.method(globalThis, "fetch", view.fetcher);
  try {
    await view.show();
    assert.match(view.host.textContent ?? "", /Only an admin can allow it/);
    assert.ok(view.host.querySelector("button") === null);
  } finally { await view.close(); }
});

test("a yes in chat reaches the bot in a turn of its own, which has the computer", async (t) => {
  const { default: ClaudeToolCallCard } = await import("@/app/chat/ClaudeToolCallCard");
  const { ChatPaneBotContext } = await import("@/app/chat/chatPaneBot");
  const { ChatStreamActionsContext } = await import("@/app/chat/stream/chatStreamActions");
  const { useAppStore } = await import("@/lib/useAppStore");
  useAppStore.setState({ selectedUser: "casey" });
  const sent: { botId: string; afterTurn?: boolean; userMessage?: { content: string } }[] = [];
  const actions = { startStream: async (send: (typeof sent)[number]) => { sent.push(send); } } as unknown as React.ContextType<typeof ChatStreamActionsContext>;
  const call = { id: "1", name: "mcp__bawthub__computer_access_request", arguments: {}, result: JSON.stringify({ status: "requested" }), status: "completed", createdAt: "2026-01-01T00:00:00Z" };
  const view = await mount(true, () => {}, [], (
    <ChatPaneBotContext.Provider value="jo"><ChatStreamActionsContext.Provider value={actions}>
      <ClaudeToolCallCard call={call as unknown as React.ComponentProps<typeof ClaudeToolCallCard>["call"]} defaultExpanded={false} groupViewLevel="minimal" />
    </ChatStreamActionsContext.Provider></ChatPaneBotContext.Provider>
  ));
  t.mock.method(globalThis, "fetch", view.fetcher);
  try {
    await view.show();
    assert.ok(!view.host.querySelector(".tool-card-head"), "the question stands alone, with no tool header or green check");
    await act(async () => view.button("Let my bots use this computer")!.click());
    assert.deepEqual(sent.map((send) => [send.botId, send.afterTurn, send.userMessage?.content]), [["jo", true, "Yes, you can use this computer now."]]);
  } finally { await view.close(); }
});
