import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

import { normalizeHistoryPayload } from "../history/normalize";
import { messageByIdSummary, parseMessagesFind } from "../toolResults/messageResults";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { DreamLine } from "./DreamLine";
import { placeDreams, useDreams } from "./dreams";

const say = (id: string, second: number) => ({ id, role: "user" as const, content: id, timestamp: second });
const raw = (id: string, at: number, anchor: string) => ({ id, at, session_id: "s", anchor_message_id: anchor, content: `text of ${id}` });
const rows = [say("m1", 100), say("m2", 110), say("m3", 500)];
const place = (loaded = rows, hasNewer = false, shown = loaded) => {
  const { before, after } = placeDreams(useDreams.getState().byId, loaded, shown, hasNewer);
  return { before: Object.fromEntries(Object.entries(before).map(([i, d]) => [i, d.map((x) => x.id)])), after: after.map((d) => d.id) };
};

beforeEach(() => useDreams.setState({ byId: {}, open: {} }));

test("a history page's dream sits at its time and is never one of the messages", () => {
  const page = normalizeHistoryPayload({ messages: rows, dreams: [raw("d1", 300, "m2")] });
  assert.deepEqual(page.messages.map((m) => m.id), ["m1", "m2", "m3"]);
  assert.deepEqual(place(), { before: { 2: ["d1"] }, after: [] });
});

test("a live dream goes below the last message, and stays put when the user returns", () => {
  dispatchUnifiedEvent(JSON.stringify({ _type: "dream", bot_id: "sample-bot", user_id: "sample-user", dream: raw("d1", 300, "m2") }));
  assert.deepEqual(place(rows.slice(0, 2)), { before: {}, after: ["d1"] });
  assert.deepEqual(place(rows), { before: { 2: ["d1"] }, after: [] });
});

test("a dream shows only while its message is loaded, a hidden one included", () => {
  normalizeHistoryPayload({ messages: rows, dreams: [raw("d1", 300, "m2")] });
  assert.deepEqual(place([rows[0], rows[2]]), { before: {}, after: [] });
  assert.deepEqual(place(rows, false, [rows[0], rows[2]]), { before: { 1: ["d1"] }, after: [] });
  assert.deepEqual(place(rows.slice(0, 2), true), { before: {}, after: [] });
});

test("the line keeps its text out of the page until it is clicked", async () => {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<DreamLine dream={{ id: "d1", at: 300, anchorId: "m2", content: "a tall green boat" }} />));
    const button = host.querySelector("button")!;
    assert.equal(host.textContent, "Had a dream");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    await act(async () => button.click());
    assert.equal(host.textContent?.includes("a tall green boat"), true);
    await act(async () => button.click());
    assert.equal(host.textContent, "Had a dream");
  } finally { await act(async () => root.unmount()); }
});

test("tool cards list dreams apart from messages and never quote one in a closed header", () => {
  const dream = { id: "d1", bot: "sample-bot", ts: "2026-01-15T03:00:00Z", speaker: "dream", snippet: "[Dream.] a boat" };
  const view = parseMessagesFind({ status: "no_match", dreams: [dream] });
  assert.equal(view?.total, 0);
  assert.deepEqual(view?.dreams.map((d) => d.speaker), ["dream"]);
  const result = { id: "d1", role: "dream", content: "[Dream.] a boat", timestamp: 300 };
  assert.equal(messageByIdSummary({ status: "completed", result, arguments: { bot_id: "sample-bot" } }), "a dream");
});
