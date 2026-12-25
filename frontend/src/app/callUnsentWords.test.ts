import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import "./chat/testLocalStorage";
import { readDevicePreference, writeDevicePreference } from "./devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { keepUnsentCallWords, recoverUnsentCallWords, unsentCallWords } from "./callUnsentWords";
import { getChatDraft, useChatUiStore } from "./chat/useChatUiStore";
import { useVoiceCallControls } from "./voiceCallControls";

const KEY = DEVICE_PREF_KEYS.callUnsentWords;
const BOT = "sample-bot";
const store = useVoiceCallControls;
const inPhase = (conversationPhase: string) => ({ callBot: BOT, conversationPhase }) as never;

/** The browser hands the lock over a moment after the window that held it is gone. */
const recovered = async () => { await new Promise((r) => setTimeout(r, 5)); recoverUnsentCallWords(); await new Promise((r) => setTimeout(r, 5)); };

beforeEach(() => {
  writeDevicePreference(KEY, null);
  useChatUiStore.getState().setDraft(BOT, "");
  store.setState({ controls: inPhase("listening"), localControls: inPhase("listening"), liveUserText: "", pendingSubmit: null, sendOnKeyword: true, sendKeyword: "send it", callThread: null });
});

test("what a reload leaves behind goes to the message box, once", async () => {
  const stop = keepUnsentCallWords();
  store.setState({ liveUserText: "buy milk" });
  store.setState({ liveUserText: "buy milk and eggs" });
  stop(); // the page goes away
  useChatUiStore.getState().setDraft(BOT, "typed");
  await recovered();
  assert.equal(getChatDraft(BOT), "typed buy milk and eggs");
  await recovered();
  assert.equal(getChatDraft(BOT), "typed buy milk and eggs");
});

test("held words are the server's transcript; sent words leave nothing behind", async () => {
  const stop = keepUnsentCallWords();
  store.setState({ liveUserText: "uh buy milk", pendingSubmit: { text: "Buy milk.", seconds: 0, deadline: 0, keyword: "send it" } });
  assert.equal(unsentCallWords(store.getState()), "Buy milk.");
  store.setState({ pendingSubmit: null, controls: inPhase("waiting_llm") });
  stop();
  await recovered();
  assert.equal(getChatDraft(BOT), "");
});

test("a private conversation and a call without the setting save nothing", () => {
  for (const off of [{ callThread: "private-1" }, { sendOnKeyword: false }]) {
    store.setState({ callThread: null, sendOnKeyword: true, ...off } as never);
    const stop = keepUnsentCallWords();
    store.setState({ liveUserText: "buy milk" });
    stop();
    assert.equal(readDevicePreference(KEY), null);
    store.setState({ liveUserText: "" });
  }
});

test("another window never takes the words of a call that is still going", async () => {
  const stop = keepUnsentCallWords();
  store.setState({ liveUserText: "buy milk" });
  await recovered();
  assert.equal(getChatDraft(BOT), "");
  stop();
  await recovered();
  assert.equal(getChatDraft(BOT), "buy milk");
});
