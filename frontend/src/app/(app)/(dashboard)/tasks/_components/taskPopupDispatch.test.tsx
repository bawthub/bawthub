// TASK-3969: each button in the task popup that starts a bot sends it exactly
// one message. The server messages a bot it hands a card to unless the write
// says `hold`; Execute, Plan and Request Changes are each one POST /dispatch.
import "@/app/chat/RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import type { AgentTask, TaskStatus } from "@/app/tasks/api";
import { useAppStore } from "@/lib/useAppStore";
import { BOTS_QUERY_KEY, type BotRecord } from "@/lib/useBots";

// The page's writes announce themselves with `new Event`, which happy-dom only takes as its own.
Object.assign(globalThis, {
  Event: window.Event, CustomEvent: window.CustomEvent,
  requestAnimationFrame: (run: () => void) => setTimeout(run, 0), cancelAnimationFrame: clearTimeout,
});

let refusal: string | null;
const dispatches: Record<string, unknown>[] = [];
const serverMessages: string[] = [];
let card: AgentTask;

mock.module("@/lib/bots/useBotIcon", { namedExports: { useBotIcon: () => () => null } });
mock.module(new URL("./BotSelector.tsx", import.meta.url).href, {
  defaultExport: ({ onSelect }: { onSelect: (slug: string) => void }) =>
    <button type="button" onClick={() => onSelect("coder")}>Pick coder</button>,
});

let ReviewPanel: typeof import("./ReviewPanel").default;
let BotDispatchPanel: typeof import("./BotDispatchPanel").default;
before(async () => {
  ({ default: ReviewPanel } = await import("./ReviewPanel"));
  ({ default: BotDispatchPanel } = await import("./BotDispatchPanel"));
});

const LIVE = ["QUEUED", "IN_PROGRESS"];
const realFetch = globalThis.fetch;
let root: Root;
let host: HTMLElement;
let client: QueryClient;

beforeEach(() => {
  refusal = null;
  dispatches.length = serverMessages.length = 0;
  useAppStore.setState({ selectedUser: "operator" });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  client.setQueryData(BOTS_QUERY_KEY, [{ slug: "coder", name: "Coder", agent_backend: "claude-code" }] as BotRecord[]);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const was = card;
      card = { ...card, ...body } as AgentTask;
      // markAssignment's rule: a new owner, or a card brought back to live work.
      const given = card.agentBotId !== was.agentBotId || ![...LIVE, "PLANNING"].includes(was.status);
      if (card.agentBotId && given && LIVE.includes(card.status) && body.hold !== true) serverMessages.push(card.agentBotId);
      return Response.json(card);
    }
    if (url.includes("/reviews/availability")) return Response.json({ canWrite: false });
    if (url.endsWith("/api/tasks/tasks/task-1/dispatch")) {
      dispatches.push(JSON.parse(String(init?.body)));
      card = { ...card, status: refusal ? "FAILED" : "IN_PROGRESS" } as AgentTask;
      return refusal ? Response.json({ error: refusal, code: "dispatch_failed" }, { status: 502 }) : Response.json({ ok: true, status: "dispatched" });
    }
    if (url.endsWith("/api/tasks/projects")) return Response.json([]);
    if (url.includes("turn-logs")) return Response.json({ turns: [] });
    if (url.includes("/api/tasks/tasks/")) return Response.json(card);
    return Response.json({});
  }) as typeof fetch;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  globalThis.fetch = realFetch;
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });

function setCard(status: TaskStatus, agentBotId: string | null = "coder") {
  card = { id: "task-1", shortId: "TASK-1", title: "Fixture", description: "Do it", status, agentBotId, imageUrls: [], steps: [] } as unknown as AgentTask;
}

async function show(panel: React.ReactNode) {
  await act(async () => root.render(<QueryClientProvider client={client}>{panel}</QueryClientProvider>));
}

async function press(label: string, shiftKey = false) {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  assert.ok(button, `no ${label} button`);
  await act(async () => { button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, shiftKey })); });
  await settle();
}

/** The popup's panel, reading the card from the cache the way the popup does. */
function LivePanel() {
  const { data } = useQuery<AgentTask>({ queryKey: ["task", card.id], queryFn: () => card, initialData: card });
  return <BotDispatchPanel task={data} taskId={data.id} taskStatus={data.status} currentBotId={data.agentBotId} />;
}
const dispatchPanel = () => <LivePanel />;

async function requestChanges() {
  setCard("REVIEW");
  await show(<ReviewPanel task={card} />);
  const box = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(box, "Move the button left");
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await press("Request Changes");
}

test("Request changes sends one message, with the feedback in it", async () => {
  await requestChanges();
  assert.deepEqual(serverMessages, []);
  assert.deepEqual(dispatches, [{ botId: "coder", userId: "operator", mode: "review", note: "Move the button left", freshContext: false }]);
  assert.equal(host.querySelector("textarea")!.value, "");
});

for (const [name, status] of [["Run again on a completed card", "COMPLETED"], ["Execute on a failed card", "FAILED"]] as const) {
  test(`${name} sends one message`, async () => {
    setCard(status);
    await show(dispatchPanel());
    await press("Execute", true);
    assert.deepEqual(serverMessages, []);
    assert.equal(dispatches.length, 1);
    assert.deepEqual([dispatches[0].mode, dispatches[0].reopen], ["execute", true]);
  });
}

test("Plan sends one plan message", async () => {
  setCard("QUEUED");
  await show(dispatchPanel());
  await press("Plan", true);
  assert.deepEqual(dispatches.map((d) => [d.botId, d.mode]), [["coder", "plan"]]);
  assert.deepEqual(serverMessages, []);
});

test("picking a bot for a queued card, then Execute, sends one message", async () => {
  setCard("QUEUED", null);
  await show(dispatchPanel());
  await press("Pick coder");
  assert.equal(card.agentBotId, "coder");
  assert.deepEqual([serverMessages.length, dispatches.length], [0, 0]);
  await press("Execute", true);
  assert.deepEqual([serverMessages.length, dispatches.length], [0, 1]);
});

test("picking a new bot for a card in progress still tells that bot", async () => {
  setCard("IN_PROGRESS", "other");
  await show(dispatchPanel());
  await press("Pick coder");
  assert.deepEqual(serverMessages, ["coder"]);
});

test("a refused send shows the reason and keeps the feedback for a retry", async () => {
  refusal = "Refused by the bot";
  await requestChanges();
  assert.match(host.textContent ?? "", /Refused by the bot/);
  assert.equal(host.querySelector("textarea")!.value, "Move the button left");

  setCard("COMPLETED");
  await show(dispatchPanel());
  await press("Execute", true);
  assert.match(host.textContent ?? "", /Refused by the bot/);
  assert.deepEqual(serverMessages, []);
});
