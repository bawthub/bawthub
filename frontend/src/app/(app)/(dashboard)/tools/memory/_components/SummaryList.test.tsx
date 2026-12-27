import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { SummaryItem } from "@/lib/api-types";

const window = new Window({ url: "http://localhost/bots/memory" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let reads: Record<string, Promise<SummaryItem[]>> = {};
let deletes: [string, string][] = [];
let deleteReply: () => Promise<object> = async () => ({});
let selectedBot = "helper";
mock.module("@/app/tools/api", { namedExports: { toolsApi: {
  getSummaries: async (bot: string) => {
    const summaries = await reads[bot];
    return { bot_id: bot, summaries, total_count: summaries.length };
  },
  deleteSummary: (id: string, bot: string) => { deletes.push([id, bot]); return deleteReply(); },
} } });
mock.module("@/app/tools/useToolsContext", { namedExports: { useToolsContext: () => ({ selectedBot, selectedUser: "" }) } });
mock.module("@/app/tools/toolsPageControls", { namedExports: { useToolsPageControls: () => {} } });

// Loaded after the window and mocks are in place.
async function load() {
  const [{ createRoot }, list, chat] = await Promise.all([
    import("react-dom/client"), import("./SummaryList"), import("../../chat/page"),
  ]);
  return { createRoot, SummaryList: list.default, ToolsChatPage: chat.default };
}

const row = (id: string, content: string, end = "2026-12-05T12:00:00Z"): SummaryItem =>
  ({ id, content, message_count: 12, timestamp: 1, session_end_time: end }) as SummaryItem;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
let cleanup = async () => {};
afterEach(async () => { await cleanup(); deletes = []; reads = {}; });

async function mount() {
  const { createRoot, SummaryList } = await load();
  const host = window.document.createElement("div");
  window.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const show = (bot: string) => act(async () => root.render(
    <QueryClientProvider client={client}><MemoryRouter><SummaryList key={bot} botId={bot} botName="Helper" /></MemoryRouter></QueryClientProvider>));
  cleanup = async () => { await act(async () => root.unmount()); client.clear(); host.remove(); };
  const press = async (label: string) => {
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    assert.ok(button, `no "${label}" button`);
    await act(async () => button.click());
    await settle();
  };
  return { host, show, press };
}

test("a slow answer for one bot never shows under, or deletes from, another", async () => {
  let finish: (rows: SummaryItem[]) => void = () => {};
  reads = { slow: new Promise((r) => { finish = r; }), helper: Promise.resolve([row("h1", "Tomato notes")]) };
  const { host, show, press } = await mount();
  await show("slow");
  await show("helper");
  finish([row("s1", "Someone else's notes")]);
  await settle();
  assert.match(host.textContent, /Tomato notes/);
  assert.doesNotMatch(host.textContent, /Someone else/);
  await press("Delete");
  await press("Delete summary");
  assert.deepEqual(deletes, [["h1", "helper"]]);
});

test("delete asks first, then reports what the server restored and rereads the list", async () => {
  reads = { helper: Promise.resolve([row("a", "First"), row("b", "Second", "2026-12-06T12:00:00Z")]) };
  deleteReply = async () => { reads.helper = Promise.resolve([row("a", "First")]); return { success: true, messages_restored: 9 }; };
  const { host, show, press } = await mount();
  await show("helper");
  await settle();
  assert.ok(host.textContent.indexOf("Second") < host.textContent.indexOf("First"));
  await press("Delete");
  assert.match(host.textContent, /Delete this summary\? Its 12 original messages go back into chat history\./);
  assert.equal(deletes.length, 0);
  await press("Cancel");
  assert.doesNotMatch(host.textContent, /Delete this summary/);
  await press("Delete");
  await press("Delete summary");
  assert.deepEqual(deletes, [["b", "helper"]]);
  assert.match(host.querySelector('[role="status"]')?.textContent ?? "", /Summary deleted\. 9 original messages went back/);
  assert.doesNotMatch(host.textContent, /Second/);
});

test("the result shows where the deleted row was, not at the top of a long list", async () => {
  const rows = [row("c", "Third", "2026-12-07T12:00:00Z"), row("b", "Second", "2026-12-06T12:00:00Z"), row("a", "First")];
  for (const [index, id, order] of [[1, "b", ["Third", "Summary deleted", "First"]], [2, "a", ["Third", "Second", "Summary deleted"]]] as const) {
    reads = { helper: Promise.resolve(rows) };
    deleteReply = async () => { reads.helper = Promise.resolve(rows.filter((r) => r.id !== id)); return { success: true, messages_restored: 1 }; };
    const { host, show, press } = await mount();
    await show("helper");
    await settle();
    await act(async () => [...host.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Delete")[index].click());
    await press("Delete summary");
    const at = order.map((text) => host.textContent.indexOf(text));
    assert.ok(at.every((n) => n >= 0) && at[0] < at[1] && at[1] < at[2], `${order}: ${at}`);
    await cleanup();
  }
  cleanup = async () => {};
});

test("a refusal answered with 200 is an error and keeps the summary", async () => {
  reads = { helper: Promise.resolve([row("a", "First")]) };
  deleteReply = async () => ({ success: false, detail: "Summary not found" });
  const { host, show, press } = await mount();
  await show("helper");
  await settle();
  await press("Delete");
  await press("Delete summary");
  assert.equal(host.querySelector('[role="alert"]')?.textContent, "Summary not found");
  assert.ok(host.querySelector('[role="status"]') === null);
  assert.match(host.textContent, /First/);
});

test("an old Chat History summaries link opens Memory for the bot it names", async () => {
  const { createRoot, ToolsChatPage } = await load();
  selectedBot = "previous";
  let at = "";
  function Where() { const l = useLocation(); at = l.pathname + l.search + l.hash; return l.pathname === "/chat/history" ? <ToolsChatPage /> : null; }
  const host = window.document.createElement("div");
  const root = createRoot(host as unknown as Element);
  const client = new QueryClient();
  await act(async () => root.render(
    <QueryClientProvider client={client}><MemoryRouter initialEntries={["/chat/history?bot=helper&focus=summaries"]}><Where /></MemoryRouter></QueryClientProvider>));
  await settle();
  cleanup = async () => { await act(async () => root.unmount()); client.clear(); };
  assert.equal(at, "/bots/memory?bot=helper#summaries");
});
