import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { useChatUiStore } from "../useChatUiStore";
import { SideChatStrip } from "./SideChatStrip";
import { laneKey, type ChatLane } from "./sideChatStore";
import type { SideChatView } from "./useSideChat";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const BOT = "strip-bot";
const SIDE_KEY = laneKey(BOT, "side");

test("a drafted Side message says why it can't go yet, only while Side replies", async () => {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = (lane: ChatLane, sideReplying: boolean) => act(async () => {
    const view = { side: { session_id: "s" }, lane, sideReplying, starting: false } as unknown as SideChatView;
    root.render(<SideChatStrip botId={BOT} userId="fixture-viewer" view={view} textareaRef={{ current: null }} />);
  });
  const status = () => host.querySelector("[role=status]")?.textContent;
  const draft = (text: string) => act(async () => useChatUiStore.getState().setDraft(SIDE_KEY, text));
  try {
    await show("side", true);
    assert.equal(status(), "");
    await draft("second side words");
    assert.equal(status(), "Replying…");
    await show("main", true);
    assert.equal(status(), "");
    await show("side", false);
    assert.equal(status(), "");
    assert.equal(useChatUiStore.getState().byBot[SIDE_KEY]?.draft, "second side words");
  } finally { await act(async () => root.unmount()); }
});
