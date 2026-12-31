import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { Window } from "happy-dom";
import { activeChat, markChatPaneFocused, registerChatPane, type ChatPane } from "./chatPanes";
import { testChat } from "./testChat";

const window = new Window({ url: "http://localhost/chat/rook" });
Object.defineProperty(globalThis, "window", { configurable: true, value: window });
let closes: Array<() => void> = [];
afterEach(() => { closes.forEach((close) => close()); closes = []; });

function pane(paneId: string, botId: string, visible = true): ChatPane {
  const made = {
    element: () => ({ isConnected: true, checkVisibility: () => visible }) as unknown as HTMLElement,
    context: () => testChat({ paneId, botId }),
  };
  closes.push(registerChatPane(made));
  return made;
}

test("no chat on screen", () => {
  assert.equal(activeChat(), null);
  pane("hidden", "rook", false);
  assert.equal(activeChat(), null);
});

test("two bots: the address decides until one is typed in", () => {
  const scout = pane("a", "scout");
  pane("b", "rook");
  assert.equal(activeChat()?.paneId, "b");
  markChatPaneFocused(scout);
  assert.equal(activeChat()?.paneId, "a");
});

test("two panes of one bot: a call for that bot reaches the one last typed in, and only one", () => {
  pane("a", "scout");
  const second = pane("b", "scout");
  assert.equal(activeChat("scout")?.paneId, "a");
  markChatPaneFocused(second);
  assert.equal(activeChat("scout")?.paneId, "b");
});

test("a named bot with no pane has no chat, whatever is focused", () => {
  markChatPaneFocused(pane("a", "scout"));
  assert.equal(activeChat("nova"), null);
});

test("a pane that closed is forgotten", () => {
  const scout = pane("a", "scout");
  markChatPaneFocused(scout);
  closes.pop()!();
  pane("b", "rook");
  assert.equal(activeChat()?.paneId, "b");
});
