import assert from "node:assert/strict";
import { test } from "node:test";
import { endCallInThread, routeTypedTextToCall, showPrivateThread, useVoiceCallControls, type VoiceCallControls } from "./voiceCallControls";

test("the live guess follows the heard words and a heard word replaces it (TASK-3527)", () => {
  const s = () => useVoiceCallControls.getState();
  s().clearLiveUserText();
  s().setLiveUserPartial("turn of");
  assert.equal(s().liveUserText, "turn of");
  s().setLiveUserPartial("turn off the");
  assert.equal(s().liveUserText, "turn off the");
  s().appendLiveUserText(" turn");
  s().appendLiveUserText(" off");
  assert.equal(s().liveUserText, "turn off");
  s().setLiveUserPartial("the light");
  assert.equal(s().liveUserText, "turn off the light");
  s().setLiveUserPartial("");
  assert.equal(s().liveUserText, "turn off");
  s().clearLiveUserText();
  assert.equal(s().liveUserText, "");
  assert.equal(s().liveUserPartial, "");
});

test("a call takes the private conversation on screen, and ends with it (TASK-4030)", () => {
  const store = useVoiceCallControls;
  const fresh = store.getState();
  let hungUp = 0;
  const sent: string[] = [];
  const inCall = {
    inCall: true, callBot: "bot-a", toggleCall: () => { hungUp += 1; }, sendText: (text: string) => { sent.push(text); return true; },
  } as unknown as VoiceCallControls;

  const hide = showPrivateThread("bot-a", "private-1");
  store.getState().requestStart("bot-b");
  assert.equal(store.getState().callThread, null); // another bot's call
  store.setState(fresh, true);
  store.getState().requestStart("bot-a");
  assert.equal(store.getState().callThread, "private-1");

  store.getState().setControls(inCall);
  assert.equal(routeTypedTextToCall("bot-a", "in private", { sessionId: "private-1" }), true);
  assert.equal(routeTypedTextToCall("bot-a", "ordinary pane"), false);
  assert.equal(routeTypedTextToCall("bot-a", "other thread", { sessionId: "saved-1" }), false);
  assert.deepEqual(sent, ["in private"]);

  assert.equal(endCallInThread("private-2"), false);
  assert.equal(endCallInThread("private-1"), true);
  assert.equal(hungUp, 1);
  assert.equal(store.getState().callThread, "private-1"); // until the next call

  // Left while the call was still starting: it never starts.
  store.setState(fresh, true);
  store.getState().requestStart("bot-a");
  assert.equal(endCallInThread("private-1"), true);
  assert.equal(store.getState().startRequested, false);

  hide();
  store.getState().requestStart("bot-a");
  assert.equal(store.getState().callThread, null);
  assert.equal(endCallInThread("private-1"), false);
  store.setState(fresh, true);
});

test("TASK-4338: a reply that begins clears what it answers, not a line a live voice is still hearing", () => {
  const s = () => useVoiceCallControls.getState();
  s().clearLiveUserText();
  s().appendLiveUserText(" ship it");
  s().replyBegan();
  assert.equal(s().liveUserText, "");
  s().setLiveUserPartial("ship");
  s().replyBegan();
  assert.equal(s().liveUserText, "");

  s().appendLiveUserText(" and then tell me", "lv-1");
  s().replyBegan();
  s().appendLiveUserText(" when", "lv-1");
  assert.equal(s().liveUserText, "and then tell me when");
  s().dropLiveUserItems(["lv-1"]);
  assert.equal(s().liveUserText, "");
});
