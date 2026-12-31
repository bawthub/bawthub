/** TASK-4998: each conversation has its own message box, and a private one's is gone once it is left. */
import "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { callComposerKeepOnHangUp } from "../callComposer";
import { followRenamedBots } from "../followRenamedBots";
import { useVoiceCallControls } from "../voiceCallControls";
import { settleRefusedSteer } from "./stream/gateNotice";
import { enterPrivateThread } from "./threads/privateTab";
import { PRIVATE_END_GRACE_MS, usePrivateThreadEnd } from "./threads/usePrivateThreadEnd";
import { useChatStore } from "./useChatStore";
import { chatBoxKey, getChatDraft, useChatUiStore } from "./useChatUiStore";
import type { ImageAttachment } from "./useImageAttachments";

const BOT = "sample-bot";
const OLD = chatBoxKey(BOT, "old-thread");
const ui = () => useChatUiStore.getState();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const savedKeys = () => {
  const { partialize } = useChatUiStore.persist.getOptions();
  return Object.keys((partialize!(ui()) as { byBot: object }).byBot).sort();
};

beforeEach(() => {
  useChatUiStore.setState({ byBot: {} });
  useVoiceCallControls.setState({ controls: null, callThread: null, pendingSubmit: null, liveUserText: "" });
});

test("a bot's ordinary chat and each opened conversation keep their own words", () => {
  ui().setDraft(BOT, "main words");
  ui().setDraft(OLD, "old words");
  assert.equal(chatBoxKey(BOT, null), BOT);
  assert.equal(getChatDraft(BOT), "main words");
  assert.equal(getChatDraft(OLD), "old words");
});

test("a private box is never saved, and an empty opened one isn't kept", () => {
  enterPrivateThread("private-1");
  ui().setDraft(BOT, "main words");
  ui().setDraft(OLD, "old words");
  ui().setDraft(chatBoxKey(BOT, "emptied"), "");
  ui().setDraft(chatBoxKey(BOT, "private-1"), "secret");
  assert.deepEqual(savedKeys(), [BOT, OLD]);
});

test("leaving a private conversation empties its box, with the words its call hung up on, and no other", async () => {
  const id = "private-2";
  const box = chatBoxKey(BOT, id);
  enterPrivateThread(id);
  const Pane = ({ thread }: { thread: string | null }) => { usePrivateThreadEnd(BOT, "sam", thread); return null; };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Pane thread={id} />));
  ui().setDraft(BOT, "main words");
  ui().setDraft(box, "secret");
  ui().setImages(box, () => [{ id: "a", kind: "file", previewUrl: "", dataUrl: "", file: new File(["x"], "a.txt") } as ImageAttachment]);
  const controls = {
    callBot: BOT, inCall: true, cancelPending: () => true, startOver: () => true,
    hangUp: () => { callComposerKeepOnHangUp(); useVoiceCallControls.setState({ controls: null }); },
  };
  useVoiceCallControls.setState({ controls: controls as never, localControls: controls as never, callThread: id, pendingSubmit: { text: "and this", seconds: 5, deadline: Date.now() + 5000 } });

  await act(async () => root.render(<Pane thread={null} />));
  assert.equal(getChatDraft(box), "secret", "a remount within the grace period keeps it");
  await wait(PRIVATE_END_GRACE_MS + 100);

  assert.equal(useVoiceCallControls.getState().controls, null, "the call ended with it");
  assert.equal(ui().byBot[box], undefined);
  assert.equal(getChatDraft(BOT), "main words");
  useVoiceCallControls.setState({ localControls: null });
  await act(async () => root.unmount());
});

test("leaving a private conversation drops its messages from the page, never the main chat's (TASK-5066)", async () => {
  const Pane = ({ thread }: { thread: string | null }) => { usePrivateThreadEnd(BOT, "sam", thread); return null; };
  const chat = () => useChatStore.getState();
  // The second time, the main chat has loaded over it before the conversation ends.
  for (const [id, held, left] of [["private-4", "private-4", 0], ["private-5", null, 1]] as const) {
    enterPrivateThread(id);
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Pane thread={id} />));
    chat().setMessages(BOT, [{ id: "m1", role: "user", content: "words", timestamp: "2026-10-26T12:00:00Z" }]);
    chat().setHistoryThread(BOT, held);
    await act(async () => root.unmount());
    await wait(PRIVATE_END_GRACE_MS + 100);
    assert.equal(chat().getBotState(BOT).messages.length, left);
  }
  chat().clearMessages(BOT);
});

test("words a private call never sent go to its own box, never the ordinary chat's", () => {
  useVoiceCallControls.setState({
    controls: { callBot: BOT, cancelPending: () => true } as never, callThread: "private-3",
    pendingSubmit: { text: "secret", seconds: 5, deadline: Date.now() + 5000 },
  });
  callComposerKeepOnHangUp();
  assert.equal(getChatDraft(BOT), "");
  assert.equal(getChatDraft(chatBoxKey(BOT, "private-3")), "secret");
  assert.deepEqual(savedKeys(), []);
});

test("a refused message goes back to the conversation it was sent from", () => {
  useChatStore.getState().upsertMessage(BOT, { id: "u1", role: "user", content: "from the old one", timestamp: "2026-10-26T12:00:00Z" });
  settleRefusedSteer(BOT, "u1", "from the old one", { code: "system_held", reason: "restart", until: null } as never, { box: OLD });
  assert.equal(getChatDraft(BOT), "");
  assert.equal(getChatDraft(OLD), "from the old one");
});

test("a renamed bot's boxes move with it", () => {
  ui().setDraft(BOT, "main words");
  ui().setDraft(OLD, "old words");
  followRenamedBots([{ slug: "new-id", aliases: ["samplebot"] }] as never);
  assert.equal(getChatDraft("new-id"), "main words");
  assert.equal(getChatDraft(chatBoxKey("new-id", "old-thread")), "old words");
});
