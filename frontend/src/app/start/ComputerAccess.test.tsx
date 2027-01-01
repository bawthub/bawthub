import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { MemoryRouter } from "react-router-dom";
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

const asked = [
  { bot_id: "jo", user_id: "casey", turn_id: "t1", task: "TASK-9", message_id: "m1" },
  { bot_id: "jo", user_id: "casey", turn_id: "t2", task: "TASK-10", message_id: null },
];

/**
 * Mounts `view` over a server that starts with bots shut out and `asked` waiting; `writes` is what it was sent.
 * Turn t0 asked for TASK-9 before t1 did.
 */
async function mount(t: test.TestContext, canManage: boolean, view: React.ReactNode, system = "linux") {
  notifyManager.setScheduler(queueMicrotask);
  const { createRoot } = await import("react-dom/client");
  const { useAppStore } = await import("@/lib/useAppStore");
  useAppStore.setState({ selectedUser: "casey" });
  let allowed = false;
  let requests = asked;
  const writes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/v1/setup/first-run")) return Response.json({ started: null, facts: { account: "casey" } });
    if (url === "/api/chat/bots") return Response.json({ data: [] });
    if (!url.startsWith("/api/computer-access")) return Response.json({});
    if (init?.method) {
      const body = JSON.parse(String(init.body)) as { allowed?: boolean; turnId?: string };
      writes.push(body);
      if (body.turnId) {
        const newest = body.turnId === "t0" ? "t1" : body.turnId;
        const left = requests.filter((request) => request.turn_id !== newest);
        const dismissed = left.length < requests.length;
        requests = left;
        return Response.json({ allowed, decided: true, requests, canManage, dismissed });
      }
      allowed = body.allowed === true;
    }
    const host = init?.method ? {} : { host: { system, computer: null, account: "casey" } };
    return Response.json({ allowed, decided: true, requests: allowed ? [] : requests, canManage, ...host });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>{view}</MemoryRouter></QueryClientProvider>));
  return {
    host, writes,
    press: (label: string) => act(async () => button(host, label)!.click()),
    button: (label: string) => button(host, label),
  };
}

const button = (host: HTMLElement, label: string) => [...host.querySelectorAll("button")].find((el) => el.textContent === label);

async function chatCard(turnId: string) {
  const { default: ClaudeToolCallCard } = await import("@/app/chat/ClaudeToolCallCard");
  const { ChatPaneBotContext } = await import("@/app/chat/chatPaneBot");
  const call = { id: "1", turnId, name: "mcp__bawthub__computer_access_request", arguments: {}, result: JSON.stringify({ status: "requested" }), status: "completed", createdAt: "2026-01-01T00:00:00Z" };
  return (
    <ChatPaneBotContext.Provider value="jo">
      <ClaudeToolCallCard call={call as unknown as React.ComponentProps<typeof ClaudeToolCallCard>["call"]} defaultExpanded={false} groupViewLevel="minimal" />
    </ChatPaneBotContext.Provider>
  );
}

test("the chat card asks alone, and not now answers only its own question", async (t) => {
  const view = await mount(t, true, await chatCard("t1"));
  assert.ok(!view.host.querySelector(".tool-card-head"), "the question stands alone, with no tool header or green check");
  await view.press("Not now");
  assert.deepEqual(view.writes, [{ turnId: "t1" }]);
  assert.match(view.host.textContent ?? "", /That task waits/);
  assert.ok(!view.button("Not now"));
  assert.ok(view.button("Let my bots use this computer"));
});

test("not now on the older of two questions for a task puts that task off", async (t) => {
  const view = await mount(t, true, await chatCard("t0"));
  await view.press("Not now");
  assert.deepEqual(view.writes, [{ turnId: "t0" }]);
  assert.match(view.host.textContent ?? "", /That task waits/);
});

test("on Windows the chat card says administrator rights, before and after a yes", async (t) => {
  const view = await mount(t, true, await chatCard("t1"), "windows");
  assert.match(view.host.textContent ?? "", /reach your network, with full administrator rights on this Windows PC\. Nothing changes until you press this\./);
  await view.press("Let my bots use this computer");
  assert.match(view.host.textContent ?? "", /Your bots can use this computerThey have full administrator rights on this Windows PC\./);
  assert.doesNotMatch(view.host.textContent ?? "", /same rights as/);
});

test("the chat card keeps its approved text on other systems, and shows another window's change", async (t) => {
  const view = await mount(t, true, await chatCard("t1"));
  assert.match(view.host.textContent ?? "", /can’t use this computer yetIf you allow it, they can run commands, open files and reach your network, with the same rights as casey, the account that installed BawtHub\. Nothing changes until you press this\./);
  await act(async () => { emitAppEvent("app:computer-access-changed", { access: { allowed: true, decided: true, requests: [] } }); });
  assert.match(view.host.textContent ?? "", /Your bots can use this computerThey have the same rights as casey, the account that installed BawtHub\./);
  await view.press("Turn off");
  assert.deepEqual(view.writes, [{ allowed: false }]);
});

test("the chat never says OK when nothing was put off", async (t) => {
  const view = await mount(t, true, await chatCard("gone"));
  await view.press("Not now");
  assert.deepEqual(view.writes, [{ turnId: "gone" }]);
  assert.doesNotMatch(view.host.textContent ?? "", /That task waits/);
  assert.match(view.host.querySelector("[role=alert]")!.textContent ?? "", /Nothing is waiting on this question/);
});

test("the chat card gives someone who isn't an admin no buttons", async (t) => {
  const view = await mount(t, false, await chatCard("t1"));
  assert.equal(view.host.querySelectorAll("button").length, 0);
  assert.match(view.host.textContent ?? "", /Only an admin can allow it/);
});
