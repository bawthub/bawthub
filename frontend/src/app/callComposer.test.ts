import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { callComposerCancel, callComposerEdit, callComposerFinal, callComposerLive, callComposerSend, startCallComposer } from "./callComposer";
import { getChatDraft, useChatUiStore } from "./chat/useChatUiStore";
import { useVoiceCallControls } from "./voiceCallControls";

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage ??= {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};

const BOT = "sample-bot";
let sent: string[] = [];
let stop: () => void = () => {};

beforeEach(() => {
  stop();
  sent = [];
  useChatUiStore.getState().setDraft(BOT, "");
  useVoiceCallControls.setState({ controls: { callBot: BOT, sendText: (t: string) => (sent.push(t), true) } as never, liveUserText: "" });
  stop = startCallComposer();
});

const live = (t: string) => callComposerLive(BOT, t);
const draft = () => getChatDraft(BOT);

test("live words show in the composer and are replaced in place", () => {
  useChatUiStore.getState().setDraft(BOT, "typed");
  live("hello");
  live("hello there");
  assert.equal(draft(), "typed hello there");
  live("");
  assert.equal(draft(), "typed");
});

test("a reviewed utterance is committed once and sent once", () => {
  live("this was a lazy resize");
  callComposerFinal(BOT, "this was a lazy resize", 0);
  assert.equal(draft(), "this was a lazy resize");
  live(""); // the server's live line is dropped after the cancel
  assert.equal(draft(), "this was a lazy resize");
  assert.equal(callComposerSend(), true);
  assert.deepEqual(sent, ["this was a lazy resize"]);
  assert.equal(draft(), "");
  callComposerEdit(); // nothing left to resend
  assert.deepEqual(sent, ["this was a lazy resize"]);
});

test("Edit: later utterances join the same draft and it sends as one message", () => {
  callComposerFinal(BOT, "first part", 5);
  callComposerEdit();
  live("second");
  callComposerFinal(BOT, "second part", 5);
  assert.equal(draft(), "first part second part");
  assert.equal(useVoiceCallControls.getState().pendingSubmit, null);
  assert.equal(callComposerSend(), true);
  assert.deepEqual(sent, ["first part second part"]);
});

test("sending mid-utterance keeps only the words heard afterwards", () => {
  live("grow it");
  useChatUiStore.getState().setDraft(BOT, ""); // the caller sent the composer
  live("grow it vertically");
  assert.equal(draft(), "vertically");
  callComposerFinal(BOT, "grow it vertically", 5);
  assert.equal(draft(), "vertically");
});

test("Send now leaves words still being heard in the composer", () => {
  callComposerFinal(BOT, "done bit", 5);
  live("still talking");
  assert.equal(callComposerSend(), true);
  assert.deepEqual(sent, ["done bit"]);
  assert.equal(draft(), "still talking");
});

test("Cancel removes this review's words but keeps what was typed before", () => {
  useChatUiStore.getState().setDraft(BOT, "typed");
  callComposerFinal(BOT, "oops", 5);
  assert.equal(draft(), "typed oops");
  callComposerCancel();
  assert.equal(draft(), "typed");
  assert.deepEqual(sent, []);
});
