import "@/lib/testing/dom";
import assert from "node:assert/strict";
import test from "node:test";
import { useAppStore } from "@/lib/useAppStore";
import { chatAuthorPresentation, normalizeMessageAuthor } from "../messageAuthor";
import { clearDisplayedThread,setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { useChatStore } from "../useChatStore";
import { showSavedMessage, type SavedMessage } from "./savedMessage";

const line = (id: string, role: SavedMessage["role"], timestamp: number, session_id = "s1"): SavedMessage =>
  ({ id, role, content: id, timestamp, session_id });
const shown = () => (useChatStore.getState().bots.sample?.messages ?? []).map((m) => `${m.role}:${m.id}`);

test("a saved line lands once, in order, for its own person and thread (TASK-4246)", () => {
  useAppStore.setState({ selectedUser: "casey" });
  setCurrentDisplayedThread("sample", "s1");
  const send = (message: SavedMessage, user_id = "Casey") => showSavedMessage({ bot_id: "sample", user_id, message });
  send(line("answer", "assistant", 20));
  send(line("question", "user", 10));
  send(line("question", "user", 10));
  send(line("theirs", "user", 11), "someone-else");
  send(line("elsewhere", "user", 12, "s2"));
  assert.deepEqual(shown(), ["user:question", "assistant:answer"]);
  clearDisplayedThread("sample");
});

test("a saved line names its sender from the first paint (TASK-4329)", () => {
  useAppStore.setState({ selectedUser: "casey" });
  setCurrentDisplayedThread("named", "s1");
  for (const message of [line("question", "user", 10), line("answer", "assistant", 20)]) {
    showSavedMessage({ bot_id: "named", user_id: "Casey", message });
  }
  const viewerAuthor = normalizeMessageAuthor({ entity_type: "user", entity_id: "casey", display_name: "Casey Lee", color: "#012f7b" });
  const names = useChatStore.getState().getBotState("named").messages.map((message) => {
    const shownAs = chatAuthorPresentation(message.author, undefined, {
      colorMap: {}, paletteReady: true, viewerAuthor, viewerId: "casey", viewerPending: false, botPending: false,
    });
    return [message.author?.entityType, message.author?.entityId, shownAs?.author.displayName];
  });
  assert.deepEqual(names, [["user", "casey", "Casey Lee"], ["bot", "named", "Named"]]);
  clearDisplayedThread("named");
});
