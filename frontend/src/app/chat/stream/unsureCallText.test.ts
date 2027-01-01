import "../testLocalStorage";
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { notify } from "@/lib/notifications/notify";
import { routeTypedTextToCall, settleTypedText, useVoiceCallControls } from "../../voiceCallControls";
import { useChatStore } from "../useChatStore";
import { useChatUiStore } from "../useChatUiStore";
import { takeBackUnsure } from "./unsureCallText";

const BOT = "sample-bot";
let promptId = "", back: string[] = [], warned = 0;

const inChat = (id: string, content: string) =>
  useChatStore.getState().upsertMessage(BOT, { id, role: "user", content, timestamp: "2026-01-01T00:00:00Z" } as never);

beforeEach(() => {
  back = [];
  warned = 0;
  mock.method(notify, "warning", () => { warned++; return "notice"; });
  useChatStore.getState().clearMessages(BOT);
  useChatUiStore.getState().setDraft(BOT, "");
  useVoiceCallControls.setState({ callThread: null, liveUserText: "", controls: {
    inCall: true, callBot: BOT, callSession: "call-1",
    sendText: (_: string, o: { promptId: string }) => (promptId = o.promptId, true),
  } as never });
});
afterEach(() => mock.restoreAll());

function type(text: string) {
  const restore = (t: string) => void back.push(t);
  assert.ok(routeTypedTextToCall(BOT, text, { restore, unsure: takeBackUnsure(BOT, BOT, text, restore) }));
}

test("text the call can't vouch for goes back with a warning, even when the chat has older words like it", () => {
  inChat("old", "buy milk");
  type("buy milk");
  settleTypedText(promptId, "unsure");
  assert.deepEqual([back, warned], [["buy milk"], 1]);
});

test("a call that ends before answering gives the text back", () => {
  type("buy milk");
  useVoiceCallControls.setState({ controls: null });
  assert.deepEqual([back, warned], [["buy milk"], 1]);
});

for (const [name, arrive] of [
  ["reached the chat", () => inChat("new", "buy milk")],
  ["is still in the call's unsent words", () => useVoiceCallControls.setState({ liveUserText: "wait buy milk" })],
  ["is already in the box", () => useChatUiStore.getState().setDraft(BOT, "buy milk")],
] as const) {
  test(`text that ${name} is not put back twice`, () => {
    type("buy milk");
    arrive();
    settleTypedText(promptId, "unsure");
    assert.deepEqual([back, warned], [[], 0]);
  });
}

test("an unrelated word in the draft or live speech doesn't swallow a short reply", () => {
  type("no");
  useChatUiStore.getState().setDraft(BOT, "not sure about lunch");
  useVoiceCallControls.setState({ liveUserText: "piano" });
  settleTypedText(promptId, "unsure");
  assert.deepEqual([back, warned], [["no"], 1]);
});

test("admitted text stays gone and refused text returns without the warning", () => {
  type("one");
  settleTypedText(promptId, "admitted");
  type("two");
  settleTypedText(promptId, "refused");
  assert.deepEqual([back, warned], [["two"], 0]);
});
