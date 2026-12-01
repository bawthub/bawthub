import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { randomUuid } from "../../../lib/randomUuid";
import { useChatStore, type Message } from "../useChatStore";
import { HistoryRequestOwner } from "./historyRequestOwner";
import { normalizeHistoryPayload } from "./normalize";
import { useHistoryPagination } from "./useHistoryPagination";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const timestamp = 1800000000;
const message = (id: string): Message => ({ id, role: "user", content: id, timestamp });

async function mount(messages: Message[], handler: (url: URL) => Response | Promise<Response>) {
  const { createRoot } = await import("react-dom/client");
  const bot = `pagination-test-${randomUuid()}`;
  const owner = new HistoryRequestOwner(bot);
  const requests: URL[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input), "http://localhost");
    requests.push(url);
    return handler(url);
  };
  useChatStore.getState().setMessages(bot, messages);
  useChatStore.getState().setPagination(bot, true, timestamp);
  useChatStore.getState().setNewerPagination(bot, true, timestamp);
  useChatStore.getState().setHistoryUsesUserFilter(bot, true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let api!: ReturnType<typeof useHistoryPagination>;
  function Fixture() {
    api = useHistoryPagination({
      selectedBot: bot, selectedUser: "viewer", sessionId: "thread",
      fetchToolActivity: async () => {}, owner,
    });
    return null;
  }
  await act(async () => root.render(<Fixture />));
  return {
    owner, requests, get api() { return api; },
    get state() { return useChatStore.getState().getBotState(bot); },
    async cleanup() {
      await act(async () => root.unmount());
      host.remove();
      globalThis.fetch = originalFetch;
      useChatStore.setState(state => {
        const bots = { ...state.bots }; delete bots[bot]; return { bots };
      });
    },
  };
}

for (const direction of ["older", "newer"] as const) {
  test(`${direction} paging retains timestamp peers using a fresh message ID per page`, async () => {
    const ids = ["a", "b", "c"];
    const initial = direction === "older" ? "c" : "a";
    const key = direction === "older" ? "before" : "after";
    const ui = await mount([message(initial)], url => {
      const cursor = url.searchParams.get(key);
      assert.notEqual(cursor, String(timestamp), "must not erase the boundary's ID");
      const next = ids.indexOf(cursor!) + (direction === "older" ? -1 : 1);
      const hasMore = direction === "older" ? next > 0 : next < ids.length - 1;
      return Response.json({
        messages: [message(ids[next])], has_more: hasMore, has_older: hasMore, has_newer: hasMore,
        oldest_timestamp: timestamp, newest_timestamp: timestamp,
      });
    });
    try {
      const load = direction === "older" ? ui.api.loadOlderMessages : ui.api.loadNewerMessages;
      for (let index = 0; index < 2; index++) {
        await act(async () => { assert.equal(await load(), "loaded"); });
      }
      assert.deepEqual(ui.state.messages.map(row => row.id), ids);
      assert.deepEqual(ui.requests.map(url => url.searchParams.get(key)),
        direction === "older" ? ["c", "b"] : ["a", "b"]);
      assert.ok(ui.requests.every(url => url.searchParams.get("user_id") === "viewer"
        && url.searchParams.get("session_id") === "thread"));
    } finally { await ui.cleanup(); }
  });

  test(`${direction} paging retries a rejected local ID once using the legacy timestamp`, async () => {
    const key = direction === "older" ? "before" : "after";
    const ui = await mount([message("local-pending")], url =>
      url.searchParams.get(key) === "local-pending"
        ? Response.json({ detail: "Invalid cursor" }, { status: 400 })
        : Response.json({ messages: [], has_more: false, has_newer: false }));
    try {
      await act(async () => {
        const load = direction === "older" ? ui.api.loadOlderMessages : ui.api.loadNewerMessages;
        assert.equal(await load(), "loaded");
      });
      assert.deepEqual(ui.requests.map(url => url.searchParams.get(key)), ["local-pending", String(timestamp)]);
      assert.equal(ui.api.isLoadingOlder, false);
    } finally { await ui.cleanup(); }
  });
}

test("an invalidated ID request cannot start a timestamp fallback", async () => {
  let invalidate = () => {};
  const ui = await mount([message("local-pending")], () => {
    invalidate();
    return Response.json({ detail: "Invalid cursor" }, { status: 400 });
  });
  invalidate = ui.owner.invalidate;
  try {
    await act(async () => { assert.equal(await ui.api.loadOlderMessages(), "stale"); });
    assert.equal(ui.requests.length, 1);
  } finally { await ui.cleanup(); }
});

test("forward pages use server timestamps, not display bumps or a pending tail", async () => {
  const initial = normalizeHistoryPayload({
    messages: ["a", "b", "c"].map(message), newest_timestamp: timestamp,
  }).messages;
  const pending = { ...message("pending"), timestamp: timestamp + 50 };
  const ui = await mount([...initial, pending], url => {
    const id = url.searchParams.get("after");
    assert.ok(id === "c" || id === "e");
    return Response.json({
      messages: (id === "c" ? ["d", "e"] : ["f"]).map(message),
      has_newer: id === "c",
    });
  });
  try {
    for (let index = 0; index < 2; index++) {
      await act(async () => { assert.equal(await ui.api.loadNewerMessages(), "loaded"); });
    }
    assert.deepEqual(ui.requests.map(url => url.searchParams.get("after")), ["c", "e"]);
    assert.deepEqual(ui.state.messages.map(row => row.id).sort(), ["a", "b", "c", "d", "e", "f", "pending"]);
    assert.equal(ui.state.newestTimestamp, timestamp);
  } finally { await ui.cleanup(); }
});

test("a known persisted boundary is preferred over an optimistic ID at the same time", async () => {
  const persisted = normalizeHistoryPayload({ messages: [message("persisted")] }).messages;
  const ui = await mount([...persisted, message("zzz-pending")], url => {
    assert.equal(url.searchParams.get("after"), "persisted");
    return Response.json({ messages: [], has_newer: false });
  });
  try {
    await act(async () => { assert.equal(await ui.api.loadNewerMessages(), "loaded"); });
    assert.equal(ui.requests.length, 1);
  } finally { await ui.cleanup(); }
});

test("legacy rows without IDs still page with a timestamp directly", async () => {
  const ui = await mount([{ role: "user", content: "legacy", timestamp }], () =>
    Response.json({ messages: [], has_more: false }));
  try {
    await act(async () => { assert.equal(await ui.api.loadOlderMessages(), "loaded"); });
    assert.equal(ui.requests[0].searchParams.get("before"), String(timestamp));
  } finally { await ui.cleanup(); }
});
