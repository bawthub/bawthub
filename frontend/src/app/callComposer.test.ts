import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { callComposerClearDraft, callComposerEdit, callComposerKeepOnHangUp, callComposerFinal, callComposerHolds, callComposerSendDraft, startCallComposer, useCallComposerHeld } from "./callComposer";
import { getChatDraft, useChatUiStore } from "./chat/useChatUiStore";
import { useVoiceCallControls } from "./voiceCallControls";

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage ??= {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};

const BOT = "sample-bot";
let cancelled = 0;
let sent: string[] = [];
let stop: () => void = () => {};

beforeEach(() => {
  stop();
  cancelled = 0;
  sent = [];
  useChatUiStore.getState().setDraft(BOT, "");
  useVoiceCallControls.setState({ controls: { callBot: BOT, cancelPending: () => (cancelled++, true), sendText: (t: string) => (sent.push(t), true) } as never, liveUserText: "", pendingSubmit: null });
  stop = startCallComposer();
});

const draft = () => getChatDraft(BOT);
const review = (text: string) => useVoiceCallControls.setState({ pendingSubmit: { text, seconds: 5, deadline: Date.now() + 5000 } });

test("before Edit the server keeps each utterance; the composer is untouched", () => {
  assert.equal(callComposerFinal(BOT, "turn the lights off"), false);
  assert.equal(draft(), "");
});

test("Edit stops the countdown and moves the words into the composer once", () => {
  useChatUiStore.getState().setDraft(BOT, "typed");
  review("turn the lights off");
  assert.equal(callComposerEdit(), BOT);
  assert.equal(cancelled, 1);
  assert.equal(draft(), "typed turn the lights off");
  assert.ok(callComposerHolds(BOT));
});

test("after Edit, more speech joins the same draft instead of a second send", () => {
  review("turn the lights");
  callComposerEdit();
  assert.equal(callComposerFinal(BOT, "in the kitchen"), true);
  assert.equal(callComposerFinal(BOT, "please"), true);
  assert.equal(draft(), "turn the lights in the kitchen please");
});

test("sending or clearing the draft ends the hand-off", () => {
  review("hello");
  callComposerEdit();
  useChatUiStore.getState().setDraft(BOT, "");
  assert.ok(!callComposerHolds(BOT));
  assert.equal(callComposerFinal(BOT, "next"), false);
});

test("the call ending ends the hand-off and leaves the draft", () => {
  review("keep this");
  callComposerEdit();
  useVoiceCallControls.setState({ controls: null });
  assert.ok(!callComposerHolds(BOT));
  assert.equal(draft(), "keep this");
});

test("Edit with nothing under review does nothing", () => {
  assert.equal(callComposerEdit(), null);
  assert.equal(cancelled, 0);
});

test("the bar's held state follows Edit, and Send / Clear end it", () => {
  review("first");
  callComposerEdit();
  assert.equal(useCallComposerHeld.getState().bot, BOT);
  callComposerFinal(BOT, "second");
  assert.equal(callComposerSendDraft(), true);
  assert.deepEqual(sent, ["first second"]);
  assert.equal(useCallComposerHeld.getState().bot, null);
  review("again");
  callComposerEdit();
  callComposerClearDraft();
  assert.equal(draft(), "");
  assert.equal(useCallComposerHeld.getState().bot, null);
});

test("hanging up during review keeps the utterance as a draft", () => {
  useChatUiStore.getState().setDraft(BOT, "typed");
  review("and also the porch light");
  assert.equal(callComposerKeepOnHangUp(), BOT);
  assert.equal(cancelled, 1);
  assert.equal(draft(), "typed and also the porch light");
  assert.equal(useVoiceCallControls.getState().pendingSubmit, null);
});

test("hanging up with nothing in review leaves the composer alone", () => {
  assert.equal(callComposerKeepOnHangUp(), null);
  assert.equal(cancelled, 0);
  assert.equal(draft(), "");
});
