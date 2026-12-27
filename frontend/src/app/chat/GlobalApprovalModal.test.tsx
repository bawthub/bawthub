import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Link } from "react-router-dom";
import { Window } from "happy-dom";

/**
 * TASK-4267: the address a phone notification opens shows that exact approval,
 * from a cold start too, or its decision when it is already over.
 */
const window = new Window({ url: "http://localhost/home" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Node: { configurable: true, value: window.Node },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  Event: { configurable: true, value: window.Event },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

// The card has its own tests; which approval it is given is the contract here.
mock.module("./ApprovalCard", { namedExports: { ApprovalCard: ({ botId, requestId, onNavigate }: { botId: string; requestId: string; onNavigate: () => void }) =>
  <div data-card={`${botId}/${requestId}`}>
    <Link to="/chat/worker?message=m1" onClick={onNavigate} aria-label="Conversation" />
    <Link to="/tools/approvals" aria-label="Governance" />
  </div> } });
mock.module("../notifications/InterBotRelay", { namedExports: { useRelayParty: (id: string) => ({ name: id, palette: {}, bot: null }) } });
mock.module("@/lib/bots/BotChip", { namedExports: { BotChip: ({ name }: { name: string }) => <span>{name}</span> } });

let Modal: typeof import("./GlobalApprovalModal").default;
let modal: typeof import("./useApprovalModalStore").useApprovalModalStore;
let chat: typeof import("./useChatStore").useChatStore;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  Modal = (await import("./GlobalApprovalModal")).default;
  modal = (await import("./useApprovalModalStore")).useApprovalModalStore;
  chat = (await import("./useChatStore")).useChatStore;
  ({ createRoot } = await import("react-dom/client"));
});

const row = (over: object) => ({ id: "req-1", bot_id: "worker", tool_name: "email_send", label: "Send an email",
  tool_arguments: {}, created_at: "2026-01-05T17:00:00Z", status: "pending", ...over });
const at = () => window.location.pathname + window.location.search + window.location.hash;
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const popup = () => document.body.textContent ?? "";
const card = () => document.querySelector<HTMLElement>("[data-card]")?.dataset.card;

type Answer = (url: URL) => unknown[];
type Context = { after: (fn: () => Promise<void>) => void; mock: typeof mock };
async function open(t: Context, address: string, answer: Answer) {
  window.history.pushState(null, "", address);
  return load(t, answer);
}
/** Starts the app at the address and history entry the window is on, as a reload does. */
async function load(t: Context, answer: Answer) {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) =>
    Response.json({ requests: answer(new URL(String(input), "http://localhost")) }));
  modal.setState({ open: null, dismissed: new Set() });
  chat.setState({ pendingApprovalsByBot: {} });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}><BrowserRouter><Modal /></BrowserRouter></QueryClientProvider>));
  let mounted = true;
  const stop = async () => { if (mounted) await act(async () => root.unmount()); mounted = false; host.remove(); };
  t.after(stop);
  await settle();
  return stop;
}

test("a waiting approval opens on its own card and leaves the address", async (t) => {
  await open(t, "/chat/worker?message=m1&approval=req-1#end", () => [row({ id: "req-2" }), row({})]);
  assert.equal(card(), "worker/req-1");
  assert.equal(at(), "/chat/worker?message=m1#end");
});

test("one closed earlier still opens from its notification", async (t) => {
  await open(t, "/chat/worker", () => [row({})]);
  assert.equal(card(), undefined);
  await act(async () => {
    modal.setState({ dismissed: new Set(["req-1"]) });
    window.history.pushState(null, "", "/chat/worker?approval=req-1");
    window.dispatchEvent(new window.PopStateEvent("popstate"));
  });
  await settle();
  assert.equal(card(), "worker/req-1");
});

test("an approval that is already over shows its decision", async (t) => {
  await open(t, "/chat/worker?approval=req-1", (url) => url.searchParams.get("status") === "pending" ? []
    : [row({ id: "req-2", status: "approved" }), row({ status: "denied", resolved_by: "sample-user" })]);
  assert.equal(card(), undefined);
  assert.match(popup(), /Denied/);
  assert.match(popup(), /Decided by sample-user/);
  assert.doesNotMatch(popup(), /Approved|Loading/);
});

test("a waiting approval gets its card even when the pending read fails", async (t) => {
  await open(t, "/chat/worker?approval=req-1", (url) => {
    if (url.searchParams.get("status") === "pending") throw new Error("offline");
    return [row({})];
  });
  assert.equal(card(), "worker/req-1");
  // Decided somewhere this window didn't hear about: the popup catches up.
  t.mock.method(globalThis, "fetch", async () => Response.json({ requests: [row({ status: "approved" })] }));
  await act(async () => chat.setState({ pendingApprovalsByBot: {} }));
  await settle();
  assert.match(popup(), /Approved/);
});

test("a failed read offers a retry instead of claiming it is over", async (t) => {
  let down = true;
  await open(t, "/chat/worker?approval=req-1", () => {
    if (down) throw new Error("offline");
    return [row({})];
  });
  assert.match(popup(), /Couldn't load this approval/);
  assert.doesNotMatch(popup(), /no longer awaiting/);
  down = false;
  await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Try again")!.click());
  await settle();
  assert.equal(card(), "worker/req-1");
});

test("an approval nobody has a record of says so", async (t) => {
  await open(t, "/chat/worker?approval=gone", () => []);
  assert.match(popup(), /no longer awaiting a decision/);
});

const press = (label: string) => act(async () => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());
/** The browser's Back button. */
const back = async () => { await act(async () => window.history.back()); await settle(); };
/** A page to come back to, then the approval's link followed inside the running app. */
async function follow(t: Context, answer: Answer) {
  const stop = await open(t, "/home", answer);
  await act(async () => {
    window.history.pushState({ idx: 1 }, "", "/chat/worker?approval=req-1");
    window.dispatchEvent(new window.PopStateEvent("popstate"));
  });
  await settle();
  return stop;
}

test("Back closes the popup and stays on its page, and the next Back leaves", async (t) => {
  await follow(t, () => [row({})]);
  assert.equal(card(), "worker/req-1");
  await back();
  assert.equal(modal.getState().open, null);
  assert.equal(at(), "/chat/worker");
  await back();
  assert.equal(at(), "/home");
  assert.equal(modal.getState().open, null);
});

test("closing leaves no extra Back step", async (t) => {
  await follow(t, () => [row({})]);
  await press("Close");
  await settle();
  assert.equal(modal.getState().open, null);
  assert.equal(at(), "/chat/worker");
  await back();
  assert.equal(at(), "/home");
});

test("one opened from the bell or popping up by itself closes with Back too", async (t) => {
  for (const show of ["openApproval", "autoOpenApproval"] as const) {
    await open(t, "/home?view=all", () => [row({})]);
    await act(async () => modal.getState()[show]("req-1", "worker"));
    await settle();
    assert.equal(card(), "worker/req-1");
    await back();
    assert.equal(modal.getState().open, null, show);
    assert.equal(at(), "/home?view=all", show);
  }
});

test("Back from a link in the popup skips the closed popup", async (t) => {
  for (const link of ["Conversation", "Governance"]) {
    const stop = await follow(t, () => [row({})]);
    await press(link);
    await settle();
    if (link === "Governance") await press("Close"); // This one leaves the popup up.
    await settle();
    assert.equal(modal.getState().open, null, link);
    const there = at();
    await stop();
    const stopAgain = await load(t, () => [row({})]); // Reloading there forgets nothing.
    await back();
    assert.equal(modal.getState().open, null, link);
    assert.equal(at(), "/chat/worker", link);
    await act(async () => window.history.forward());
    await settle();
    assert.equal(at(), there, link);
    assert.equal(modal.getState().open, null, link);
    await back();
    await back();
    assert.equal(at(), "/home", link);
    await stopAgain();
  }
});

test("a reload brings the popup back the way it was opened", async (t) => {
  for (const [show, stays] of [["openApproval", true], ["autoOpenApproval", false]] as const) {
    const stop = await open(t, "/home", () => [row({})]);
    await act(async () => modal.getState()[show]("req-1", "worker"));
    await settle();
    await stop();
    const stopAgain = await load(t, () => [row({})]);
    assert.equal(card(), "worker/req-1", show);
    await act(async () => modal.getState().resolveApproval("req-1"));
    assert.equal(modal.getState().open !== null, stays, show);
    await stopAgain();
  }
});

test("an open popup shows a decision made elsewhere", async (t) => {
  let status = "pending";
  await open(t, "/chat/worker?approval=req-1", (url) =>
    url.searchParams.get("status") === "pending" && status !== "pending" ? [] : [row({ status, resolved_by: "sample-user" })]);
  assert.equal(card(), "worker/req-1");
  status = "denied";
  const { handleApprovalResolved } = await import("./unifiedApprovalHandlers");
  await act(async () => handleApprovalResolved({ _type: "approval_resolved", bot_id: "worker", user_id: "sample-user", request_id: "req-1", status, ts: 1 }));
  await settle();
  assert.equal(card(), undefined);
  assert.match(popup(), /Denied/);
});

test("one that popped up by itself, or is being decided here, closes when decided", async () => {
  const store = modal.getState();
  modal.setState({ open: null, dismissed: new Set() });
  store.autoOpenApproval("req-1", "worker");
  store.resolveApproval("req-1");
  assert.equal(modal.getState().open, null);
  store.openApproval("req-1", "worker");
  store.decidingApproval("req-1", true);
  store.resolveApproval("req-1");
  assert.equal(modal.getState().open, null);
});

test("after a decision fails to send, the popup goes back to how it was opened", () => {
  const store = modal.getState();
  for (const [show, stays] of [["openApproval", true], ["autoOpenApproval", false]] as const) {
    modal.setState({ open: null, dismissed: new Set() });
    store[show]("req-1", "worker");
    store.decidingApproval("req-1", true);
    store.decidingApproval("req-1", false);
    store.resolveApproval("req-1");
    assert.equal(modal.getState().open !== null, stays, show);
  }
});

test("a decision made while the popup is still reading wins over the old row", async (t) => {
  const { markApprovalEvent } = await import("./approvalHydrationGuard");
  let reads = 0;
  await open(t, "/chat/worker?approval=req-1", (url) => {
    if (url.searchParams.get("status") === "pending") return [];
    if (reads++) return [row({ status: "approved" })];
    markApprovalEvent("worker");
    return [row({})];
  });
  assert.equal(card(), undefined);
  assert.match(popup(), /Approved/);
});

test("the parameter means nothing outside a bot's chat", async (t) => {
  await open(t, "/home?approval=req-1", () => []);
  assert.equal(modal.getState().open, null);
  assert.equal(at(), "/home?approval=req-1");
});
