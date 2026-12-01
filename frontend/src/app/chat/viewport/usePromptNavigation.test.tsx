import assert from "node:assert/strict";
import test from "node:test";
import React, { act, createRef } from "react";
import { Window } from "happy-dom";
import { useChatStore, type Message } from "../useChatStore";
import { usePromptNavigation } from "./usePromptNavigation";
import type { HistoryPageOutcome, MessageNavigationFilter } from "./promptSeek";

const browser = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: browser },
  document: { configurable: true, value: browser.document },
  HTMLElement: { configurable: true, value: browser.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const input = (id: string) => ({ id, role: "user", content: id, author: { entityType: "user", entityId: "fixture" } }) as Message;
const answer = (id: string) => ({ id, role: "assistant", content: id }) as Message;
const delivery = (id: string) => ({ id, role: "user", content: id, author: { entityType: "bot", entityId: "fixture-other" } }) as Message;
const botId = "navigation-fixture-only";

async function mount(messages: Message[], load: () => Promise<HistoryPageOutcome> = async () => "exhausted") {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  const scroller = document.createElement("div");
  document.body.append(host, scroller);
  const root = createRoot(host);
  const container = createRef<HTMLDivElement>();
  container.current = scroller;
  useChatStore.getState().setMessages(botId, messages);
  useChatStore.getState().setPagination(botId, true, 1);
  let api: ReturnType<typeof usePromptNavigation> | undefined;
  function Harness({ sessionId, filter }: { sessionId: string; filter: MessageNavigationFilter }) {
    api = usePromptNavigation({ botId, sessionId, filter, messages, scrollContainerRef: container,
      hasMore: true, hasMoreNewer: false, loadOlderMessages: load, loadNewerMessages: load });
    return null;
  }
  const render = async (sessionId = "first", filter: MessageNavigationFilter = "messages") => {
    await act(async () => root.render(<Harness sessionId={sessionId} filter={filter} />));
  };
  await render();
  return {
    get: () => { assert.ok(api); return api; },
    render,
    cleanup: async () => {
      await act(async () => root.unmount());
      host.remove();
      scroller.remove();
    },
  };
}

test("hook Message mode visits bot-authored inputs while Prompt mode remains human-only", async () => {
  const ui = await mount([input("human"), answer("answer"), delivery("delivery"), answer("last")]);
  try {
    await act(async () => ui.get().goPrevious());
    assert.equal(ui.get().promptJumpRequest?.messageId, "delivery");
    await ui.render("first", "prompts");
    assert.equal(ui.get().promptJumpRequest, null);
    await act(async () => ui.get().goPrevious());
    assert.equal(ui.get().promptJumpRequest?.messageId, "human");
  } finally { await ui.cleanup(); }
});

test("thread change cancels lazy seek and prevents a late result from jumping the new thread", async () => {
  let finish: ((outcome: HistoryPageOutcome) => void) | undefined;
  const ui = await mount([answer("current")], () => new Promise((resolve) => { finish = resolve; }));
  try {
    await act(async () => ui.get().goPrevious());
    assert.equal(ui.get().seekingDirection, "previous");
    await ui.render("second");
    assert.equal(ui.get().seekingDirection, null);
    assert.ok(finish);
    await act(async () => {
      useChatStore.getState().setMessages(botId, [answer("earlier"), answer("current")]);
      finish?.("loaded");
    });
    assert.equal(ui.get().promptJumpRequest, null);
    assert.equal(ui.get().failedDirection, null);
  } finally { await ui.cleanup(); }
});

test("mode change cancels lazy seek; failed page remains retryable in the same scope", async () => {
  let calls = 0;
  const ui = await mount([answer("current")], async () => { calls++; return "failed"; });
  try {
    await act(async () => ui.get().goPrevious());
    assert.equal(ui.get().failedDirection, "previous");
    await act(async () => ui.get().goPrevious());
    assert.equal(calls, 2);
    await ui.render("first", "prompts");
    assert.equal(ui.get().failedDirection, null);
  } finally { await ui.cleanup(); }
});
