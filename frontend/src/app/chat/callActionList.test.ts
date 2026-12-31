/** TASK-4660: each action does what its button does, and never claims what didn't happen. */
import "@/lib/testing/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { onAppEvent } from "@/lib/appEvents";
import { pushOverlayEscape } from "@/lib/ui/overlayStack";
import { setBotCycleHandler } from "../appActions/botCycle";
import { registerChatPane } from "../appActions/chatPanes";
import { testChat } from "../appActions/testChat";
import { runCallAction } from "./callActionList";
import { resolvePanes } from "./splitPanes";
import { getChatDraft } from "./useChatUiStore";
import { useSplitView } from "./useSplitView";

const bots = [{ slug: "ada", name: "Ada" }, { slug: "max", name: "Doctor Max" }, { slug: "zed", name: "Zed" }];
const searches: string[] = [];
const act = (action: string, text = "", avatarWindow = false, onCall = true) =>
  runCallAction(action, { bot: "ada", onCall, text, bots, openSearch: (words) => { searches.push(words); } }, avatarWindow) as { done?: string; error?: string };
const size = (width: number, wide = true) => {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });
  window.matchMedia = (() => ({ matches: wide })) as never;
};

beforeEach(() => {
  size(3000);
  window.history.replaceState({ idx: 0 }, "", "/chat/ada");
  useSplitView.setState({ extraPanes: [], pinnedBot: null, orientation: "columns" });
});

test("popup, events, search and conversations", () => {
  assert.match(act("close_popup").error!, /Nothing is open/);
  let closed = 0;
  const off = pushOverlayEscape(window, () => { closed += 1; });
  assert.ok(act("close_popup").done);
  assert.equal(closed, 1);
  off();
  let events = 0;
  const offEvents = onAppEvent("app:open-event-log", () => { events += 1; });
  assert.ok(act("open_events").done);
  offEvents();
  assert.equal(act("open_search").done, "Search is open.");
  assert.match(act("open_search", " blue lantern ").done!, /"blue lantern" typed in/);
  assert.equal(events, 1);
  assert.deepEqual(searches, ["", "blue lantern"]);
  assert.match(act("open_conversations").error!, /No chat is open/);
  const chat = testChat({ botId: "ada" });
  const close = registerChatPane({ element: () => document.body, context: () => chat });
  assert.ok(act("open_conversations").done);
  assert.deepEqual(chat.calls, ["conversations"]);
  close();
});

test("back only when there is a page to go back to", () => {
  assert.match(act("back").error!, /no earlier page/);
  window.history.pushState({ idx: 1 }, "", "/tasks");
  assert.ok(act("back").done);
});

test("words go in the message box, unsent", () => {
  assert.match(act("write_message", " ").error!, /what to write/);
  assert.match(act("write_message", "Buy milk").done!, /not sent/);
  assert.equal(getChatDraft("ada"), "Buy milk");
});

test("another active bot, or none", () => {
  assert.match(act("next_bot").error!, /No other bot/);
  const off = setBotCycleHandler((direction) => (direction === 1 ? "max" : null));
  assert.match(act("next_bot").done!, /max.*call is still with you/);
  assert.doesNotMatch(act("next_bot", "", false, false).done!, /call/);
  assert.match(act("previous_bot").error!, /No other bot/);
  off();
});

test("pin and panes, by the bot's name, where they fit", () => {
  const view = () => useSplitView.getState();
  assert.ok(act("pin_chat").done);
  assert.equal(view().pinnedBot, "ada", "no name: the bot on the call");
  assert.ok(act("pin_chat", "doctor max").done);
  assert.equal(view().pinnedBot, "max");
  assert.ok(act("unpin_chat").done);
  assert.match(act("unpin_chat").error!, /No chat is pinned/);
  assert.match(act("add_pane", "Nobody").error!, /No single bot/);
  assert.match(act("add_pane", "Ada").error!, /already has a pane/);
  assert.ok(act("add_pane", "max").done);
  assert.deepEqual(view().extraPanes, ["max"]);
  assert.ok(act("remove_pane", "Doctor Max").done);
  assert.match(act("remove_pane", "max").error!, /no extra pane/);
  size(400, false);
  assert.match(act("add_pane", "zed").error!, /no room for a second chat/);
  assert.match(act("pin_chat", "zed").error!, /too narrow to pin/);
  window.history.replaceState({ idx: 0 }, "", "/tasks");
  assert.match(act("add_pane", "zed").error!, /No chat is open/);
  assert.deepEqual([view().extraPanes, view().pinnedBot], [[], null]);
});

test("pin yourself and show me another on the right: one after the other, in that order", () => {
  assert.ok(act("pin_chat", "", false, false).done);
  assert.ok(act("add_pane", "max", false, false).done);
  const { pinnedBot, extraPanes } = useSplitView.getState();
  assert.deepEqual(resolvePanes({ urlBot: "ada", pinnedBot, extraPanes, isValid: () => true, maxPanes: 4 }), ["ada", "max"]);
  size(800);
  assert.match(act("add_pane", "zed").error!, /no room for another/);
});

test("what it says is about what is on screen, not what was kept from a wider window", () => {
  size(850, false);
  assert.match(act("pin_chat").error!, /too narrow to pin/);
  assert.ok(act("add_pane", "max").done, "two chats still fit");
  size(390, false);
  assert.match(act("add_pane", "max").error!, /no room for a second chat/);
  assert.deepEqual(useSplitView.getState().extraPanes, ["max"]);
});

test("the avatar's window and an app that doesn't know the action say so", () => {
  assert.match(act("open_events", "", true).error!, /only the avatar/);
  assert.ok(act("stop_playback", "", true).done);
  assert.match(act("constructor").error!, /doesn't know/);
});
