/** TASK-3893: an interrupted reply stays readable and its cut can be undone. */
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act, Suspense } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null });
mock.module("../../diffs/DiffDocumentModal", { defaultExport: () => null });
mock.module("@/lib/bots/BotAvatar", { namedExports: { BotAvatar: () => null } });
const win = new Window({ url: "https://example.test/chat/sample-bot" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  ResizeObserver: { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } },
  requestAnimationFrame: { configurable: true, value: win.requestAnimationFrame.bind(win) },
  cancelAnimationFrame: { configurable: true, value: win.cancelAnimationFrame.bind(win) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const CUT = "Heard part— (interrupted by user)";
const SEGMENTS = [{ heard: true, text: "Heard part" }, { heard: false, text: " and the rest." }];
const FULL = "Heard part and the rest.";
const author = { entityType: "bot", entityId: "sample-bot", status: "canonical", displayName: "Sample",
  color: "#888", avatar: null, avatarRender: null, presentationResolved: true } as const;

const load = async () => ({ ...await import("./heardReply"), ...await import("../useUnifiedEventStream"), ...await import("../history/normalize") });
const row = (extra: object) => ({ messages: [{ id: "a1", role: "assistant", content: CUT, ...extra }] });
const message = { id: "a1", role: "assistant" as const, content: CUT };

test("history, the live event and a later history page all settle the same reply", async () => {
  const { useHeardReplies, wholeReply, normalizeHistoryPayload, dispatchUnifiedEvent } = await load();
  const shown = () => wholeReply(message, useHeardReplies.getState().byId.a1).content;
  useHeardReplies.setState({ byId: {} });
  assert.equal(shown(), CUT);
  normalizeHistoryPayload(row({ heard_segments: SEGMENTS }));
  assert.equal(shown(), FULL);
  const before = useHeardReplies.getState();
  normalizeHistoryPayload(row({ heard_segments: SEGMENTS }));
  assert.equal(useHeardReplies.getState(), before, "an unchanged page redraws nothing");

  const event = (content: string, heard_segments: unknown) => dispatchUnifiedEvent(JSON.stringify({
    _type: "reply_heard", bot_id: "sample-bot", user_id: "sample-user", message_id: "a1", content, heard_segments }));
  event(FULL, null);
  assert.deepEqual(useHeardReplies.getState().byId.a1, { content: FULL, segments: null });
  event(CUT, SEGMENTS);
  assert.equal(shown(), FULL);
  // Undone in another window while this one was offline.
  normalizeHistoryPayload(row({ content: FULL, heard_segments: null }));
  assert.equal(useHeardReplies.getState().byId.a1.segments, null);
  // Rows that were never cut stay out of the store.
  normalizeHistoryPayload({ messages: [{ id: "a2", role: "assistant", content: "Fine" }] });
  assert.equal(useHeardReplies.getState().byId.a2, undefined);
});

test("pieces are cut to each text bubble, with one mark where the unheard text begins", async () => {
  const { sliceHeard } = await load();
  const segments = [{ heard: true, text: "abcd" }, { heard: false, text: "efgh" }, { heard: true, text: "ij" }];
  const all = [...sliceHeard(segments, 0, 2), ...sliceHeard(segments, 2, 4), ...sliceHeard(segments, 6, 4)];
  assert.deepEqual(all.map((p) => [p.text, p.heard, p.cutHere]), [
    ["ab", true, false], ["cd", true, false], ["ef", false, true], ["gh", false, false], ["ij", true, false]]);
});

test("the unheard rest is dimmed under one action that keeps the full reply", async () => {
  const { useHeardReplies } = await load();
  const { AssistantTurn } = await import("../AssistantTurn");
  const { createRoot } = await import("react-dom/client");
  useHeardReplies.setState({ byId: { a1: { content: CUT, segments: SEGMENTS } } });
  const View = () => {
    const reply = useHeardReplies((s) => s.byId.a1);
    return <AssistantTurn content={FULL} calls={[]} streaming={false} botId="sample-bot" palette={null} author={author}
      heard={reply.segments ? { messageId: "a1", segments: reply.segments } : undefined} />;
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const calls: string[] = [];
  let ok = false;
  const fetching = mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    return ok ? Response.json({ ok: true, content: FULL }) : new Response("no", { status: 500 });
  });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
      <Suspense fallback={null}><View /></Suspense></MemoryRouter></QueryClientProvider>));
    const bubble = () => host.querySelector("[data-assistant-bubble]")!;
    const button = () => host.querySelector<HTMLButtonElement>("[data-interrupted-here] button");
    const panel = host.querySelector("[data-unheard]")!;
    assert.match(panel.textContent!, /^Interrupted here.*and the rest\.\s*$/s);
    assert.doesNotMatch(panel.textContent!, /Heard part/);
    assert.match(bubble().textContent!, /Heard part.*Interrupted here.*Keep full reply.*and the rest\./s);

    await act(async () => button()!.click());
    assert.match(host.querySelector('[role="alert"]')!.textContent!, /Try again/);
    ok = true;
    await act(async () => button()!.click());
    assert.deepEqual(calls, Array(2).fill("POST /api/chat/history/a1/keep-full?botId=sample-bot"));
    assert.ok(button() === null);
    assert.ok(host.querySelector("[data-unheard]") === null);
    assert.equal(bubble().textContent!.trim(), FULL);
  } finally {
    fetching.mock.restore();
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
});
