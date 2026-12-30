/** TASK-4660: a call the user asked the bot to end ends after its goodbye, as if they had tapped End. */
import "@/lib/testing/dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { hangUpAfterGoodbye, isGoodbye } from "./callHangUpAfterGoodbye";
import { useVoiceCallControls, type VoiceCallControls } from "./voiceCallControls";

globalThis.requestAnimationFrame ??= ((run: FrameRequestCallback) => setTimeout(() => run(0), 0)) as never;
const TIMES = { settle: 20, first: 80, silent: 120 };
const store = () => useVoiceCallControls.getState();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The End button's own steps, shared with a tap: it marks the call as ending. */
const ending = () => !!store().ending;
const call = (over: Partial<VoiceCallControls> = {}) => {
  const controls = { inCall: true, callBot: "ada", botLabel: "Ada", conversationPhase: "waiting_llm", hangUp() {}, silence() {}, cancelPending: () => true, ...over } as VoiceCallControls;
  useVoiceCallControls.setState({ controls, localControls: controls });
};

beforeEach(() => {
  useVoiceCallControls.setState({ ending: null, botHeard: false, liveUserText: "", heardUserText: "", heardItems: [], liveUserPartial: "", pendingSubmit: null });
  call();
});
afterEach(() => useVoiceCallControls.setState({ ending: null, controls: null, localControls: null }));

test("the whole goodbye is heard, then the call ends", async () => {
  hangUpAfterGoodbye("ada", TIMES);
  store().setBotHeard(true);
  await wait(150);
  call({ conversationPhase: "listening" }); // the server has sent it all; the speakers haven't finished
  await wait(40);
  assert.equal(ending(), false);
  store().setBotHeard(false);
  await wait(40);
  assert.equal(ending(), true);
});

test("a reply that began later is waited for; a bot that says nothing is not waited for forever", async () => {
  call({ conversationPhase: "listening" });
  hangUpAfterGoodbye("ada", TIMES);
  await wait(40);
  assert.equal(ending(), false, "its goodbye may still be on its way");
  call({ conversationPhase: "waiting_llm" });
  await wait(60);
  assert.equal(ending(), false);
  await wait(90);
  assert.equal(ending(), true);
});

test("new words from the caller keep the call on, for good", async () => {
  useVoiceCallControls.setState({ liveUserText: "hang up please" }); // what asked for it, still on screen
  hangUpAfterGoodbye("ada", TIMES);
  store().setBotHeard(true);
  store().clearLiveUserText();
  store().appendLiveUserText("wait, one more thing");
  store().clearLiveUserText();
  store().setBotHeard(false);
  call({ conversationPhase: "listening" });
  await wait(150);
  assert.equal(ending(), false);
});

test("a goodbye said back ends it and is not left in the message box", async () => {
  hangUpAfterGoodbye("ada", TIMES);
  store().setBotHeard(true);
  store().appendLiveUserText("Okay, bye Ada!");
  await wait(40);
  assert.equal(ending(), false);
  store().setBotHeard(false);
  await wait(40);
  assert.equal(ending(), true);
  assert.equal(store().liveUserText, "");
});

test("a call that ended or moved to another bot is left alone", async () => {
  hangUpAfterGoodbye("ada", TIMES);
  call({ callBot: "max", conversationPhase: "listening" });
  await wait(150);
  assert.equal(ending(), false);
});

test("only a goodbye counts as one", () => {
  for (const words of ["Bye.", "okay, thank you, good night", "Talk to you later!", "All right, see you, Ada"]) assert.ok(isGoodbye(words, "Ada"), words);
  for (const words of ["okay but what about tomorrow's meeting", "bye the way", "stop", "Ada", ""]) assert.ok(!isGoodbye(words, "Ada"), words);
});
