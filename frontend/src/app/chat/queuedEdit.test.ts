import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { saved } from "./testLocalStorage";
import {
  canEditQueued, finishQueuedEdit, keepOriginalQueued, queuedEditHears, queuedEditHearsDropped, queuedEditKey, registerQueuedEditSender,
  resumeQueuedEdits, setQueuedEditText, settleArrivedEdits, startQueuedEdit, useQueuedEdits,
} from "./queuedEdit";
import { getChatDraft, useChatUiStore } from "./useChatUiStore";
import { useChatStore } from "./useChatStore";
import { useAppStore } from "@/lib/useAppStore";
import { settleTypedText, useVoiceCallControls } from "../voiceCallControls";
import { callComposerFinal, callComposerKeepOnHangUp } from "../callComposer";
import { absorbJoined } from "./turns/joinedMessages";
import { useQueuedSteers } from "./turns/queuedSteers";

const BOT = "sample-bot";
const USER = "sample-user";
const KEY = queuedEditKey(BOT, USER);
const photo = { assetId: "asset-1", kind: "image" } as never;
const message = (over = {}) => ({ id: "m1", role: "user", content: "buy milk", timestamp: "2026-01-01T00:00:00Z", ...over }) as never;
const steer = { kind: "steer", turnId: "t1" } as const;
const delivery = { kind: "delivery", deliveryId: "d1" } as const;

type Send = { text: string; id: string; assets: string[] };
let sent: Send[] = [];
let calls: string[] = [];
let answer: (url: string) => Response | Promise<Response>;
let sendResult: (options: { onNotSent: (reason: string, definite: boolean) => void }) => void | Promise<void>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const edit = () => useQueuedEdits.getState().edits[KEY];
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

globalThis.fetch = (async (url: string) => { calls.push(String(url)); return answer(String(url)); }) as never;

beforeEach(() => {
  useQueuedEdits.setState({ edits: {} });
  useQueuedSteers.setState({ messages: { m1: { botId: BOT, userId: USER, turnId: "t1", state: "queued", canCancel: true, canEscalate: true } } });
  useChatStore.getState().clearMessages(BOT);
  useAppStore.setState({ selectedUser: USER });
  useChatUiStore.getState().setDraft(BOT, "");
  useVoiceCallControls.setState({ controls: null, callThread: null, pendingSubmit: null });
  sent = [];
  calls = [];
  answer = () => json({ ok: true });
  sendResult = () => {};
  registerQueuedEditSender(BOT, async (text, options) => {
    sent.push({ text, id: options.held.messageId, assets: options.held.attachments!.map((a) => a.assetId) });
    await sendResult(options);
  });
});

let callSent: { text: string; attachments: string[] }[] = [];
let promptId = "";
function inCall() {
  callSent = [];
  useVoiceCallControls.setState({ callThread: null, controls: {
    inCall: true, callBot: BOT, callSession: "call-1", cancelPending: () => true,
    sendText: (text: string, o: { attachments: string[]; promptId: string }) => (callSent.push({ text, attachments: o.attachments }), promptId = o.promptId, true),
  } as never });
}

for (const [name, place] of [["in a running turn", steer], ["as its own next turn", delivery]] as const) {
  test(`Edit takes a message queued ${name} back before it opens, and sends one edited message`, async () => {
    let release: (r: Response) => void = () => {};
    answer = (url) => (url.includes("cancel") ? new Promise((resolve) => { release = resolve; }) : json({}));
    const started = startQueuedEdit(message({ attachments: [photo] }), BOT, USER, place);
    assert.equal(edit()?.phase, "holding");
    await finishQueuedEdit(KEY);
    assert.equal(sent.length, 0, "nothing goes out before the server gave it back");
    release(json({ ok: true }));
    await started;
    assert.equal(edit()?.phase, "editing");
    setQueuedEditText(KEY, "buy oat milk");
    await finishQueuedEdit(KEY);
    assert.deepEqual(sent.map(({ text, assets }) => ({ text, assets })), [{ text: "buy oat milk", assets: ["asset-1"] }]);
    assert.notEqual(sent[0]!.id, "m1");
    assert.equal(edit(), undefined);
    assert.equal(calls.filter((url) => url.includes("cancel")).length, 1);
    assert.ok(calls.some((url) => url.includes("/history/m1")), "the old row is removed");
  });
}

test("in a call, speech joins the end and “send it” queues it again as one message", async () => {
  inCall();
  await startQueuedEdit(message({ attachments: [photo] }), BOT, USER, steer);
  assert.equal(callComposerFinal(BOT, "and some eggs"), true);
  assert.equal(edit()?.text, "buy milk and some eggs");
  assert.equal(callComposerFinal(BOT, "and bread. Send it."), true);
  assert.equal(callSent.length, 0, "the engine first cancels the server's copy of those words");
  await settle();
  assert.deepEqual(callSent, [{ text: "buy milk and some eggs and bread.", attachments: ["asset-1"] }]);
  assert.equal(edit()?.phase, "sending", "kept until the call accepts it");
  settleTypedText(promptId, "admitted");
  assert.equal(edit(), undefined);
  assert.equal(callComposerFinal(BOT, "next thing"), false, "the call is back to normal");
});

test("in a call to a busy bot, the message showing up in the chat closes the edit", async () => {
  inCall();
  await startQueuedEdit(message(), BOT, USER, steer);
  useChatStore.getState().appendMessages(BOT, [message({ id: "older", content: "buy milk and eggs." })]);
  queuedEditHears(BOT, "and eggs. Send it.");
  await settle();
  settleArrivedEdits();
  assert.equal(edit()?.phase, "sending", "the same words from before are not this message");
  useChatStore.getState().appendMessages(BOT, [message({ id: "from-call", content: "buy milk and eggs." })]);
  settleArrivedEdits();
  assert.equal(edit(), undefined);
});

test("“send it” said while the message is still being taken back sends it once it opens", async () => {
  inCall();
  let release: (r: Response) => void = () => {};
  answer = (url) => (url.includes("cancel") ? new Promise((resolve) => { release = resolve; }) : json({}));
  const started = startQueuedEdit(message(), BOT, USER, steer);
  queuedEditHears(BOT, "and eggs. Send it.");
  assert.equal(callSent.length, 0);
  release(json({ ok: true }));
  await started;
  assert.equal(callSent[0]?.text, "buy milk and eggs.");
});

test("noise the call dropped is ignored unless it was “send it”", async () => {
  inCall();
  await startQueuedEdit(message(), BOT, USER, steer);
  assert.equal(queuedEditHearsDropped(BOT, "uh"), false);
  assert.equal(queuedEditHearsDropped(BOT, "Send it."), true);
  await settle();
  assert.equal(callSent[0]?.text, "buy milk");
});

test("words counting down when Edit is tapped, or when the call ends, join the message", async () => {
  inCall();
  const pending = (text: string) => useVoiceCallControls.setState({ pendingSubmit: { text, seconds: 3, deadline: Date.now() + 3000 } });
  pending("and eggs");
  await startQueuedEdit(message(), BOT, USER, steer);
  assert.equal(edit()?.text, "buy milk and eggs");
  pending("then send it");
  callComposerKeepOnHangUp();
  assert.equal(edit()?.text, "buy milk and eggs then send it", "hanging up never sends");
  assert.equal(edit()?.phase, "editing");
});

test("a call that refuses or ends leaves the words open", async () => {
  inCall();
  await startQueuedEdit(message(), BOT, USER, steer);
  queuedEditHears(BOT, "and eggs. Send it.");
  await settle();
  settleTypedText(promptId, "refused");
  assert.deepEqual([edit()?.phase, edit()?.text, edit()?.unsure], ["editing", "buy milk and eggs.", false]);
  void finishQueuedEdit(KEY);
  settleTypedText(promptId, "unsure");
  assert.deepEqual([edit()?.phase, edit()?.text, edit()?.unsure], ["editing", "buy milk and eggs.", true]);
});

test("speech in another bot's call, or another thread, is not taken", async () => {
  inCall();
  await startQueuedEdit(message(), BOT, USER, steer);
  assert.equal(queuedEditHears("other-bot", "hello"), false);
  useVoiceCallControls.setState({ callThread: "private-1" });
  assert.equal(queuedEditHears(BOT, "hello"), false);
  assert.equal(edit()?.text, "buy milk");
});

test("cancel restores the original text and files without merging into a waiting draft", async () => {
  useChatUiStore.getState().setDraft(BOT, "separate draft");
  await startQueuedEdit(message({ attachments: [photo] }), BOT, USER, steer);
  setQueuedEditText(KEY, "buy milk and eggs");
  useQueuedEdits.getState().patch(KEY, { attachments: [] });
  keepOriginalQueued(KEY);
  await settle();
  assert.deepEqual(sent.map(s => [s.text, s.assets]), [["buy milk", ["asset-1"]]]);
  assert.equal(getChatDraft(BOT), "separate draft");
  assert.equal(edit(), undefined);
});

test("an incomplete upload blocks send, and a refused sender keeps the edit", async () => {
  await startQueuedEdit(message(), BOT, USER, steer);
  useQueuedEdits.getState().patch(KEY, { uploadBlocked: true });
  await finishQueuedEdit(KEY);
  assert.equal(sent.length, 0);
  useQueuedEdits.getState().patch(KEY, { uploadBlocked: false, attachments: [photo] });
  registerQueuedEditSender(BOT, async () => false);
  await finishQueuedEdit(KEY);
  assert.equal(edit()?.phase, "editing");
  assert.deepEqual(edit()?.attachments, [photo]);
});

test("a changed file set is not a retry of the same words", async () => {
  await startQueuedEdit(message(), BOT, USER, steer);
  sendResult = options => options.onNotSent("uncertain", false);
  await finishQueuedEdit(KEY);
  useQueuedEdits.getState().patch(KEY, { attachments: [photo] });
  await finishQueuedEdit(KEY);
  assert.notEqual(sent[0].id, sent[1].id);
  assert.deepEqual(sent[1].assets, ["asset-1"]);
});

for (const [name, place, refusal] of [
  ["steer", steer, () => json({ ok: false, detail: "steer_already_started" }, 409)],
  ["delivery", delivery, () => json({ detail: "Delivery in state RUNNING cannot be cancelled" }, 409)],
] as const) {
  test(`already picked up (${name}): only what was added goes, as a new message`, async () => {
    inCall();
    answer = refusal;
    const started = startQueuedEdit(message({ attachments: [photo] }), BOT, USER, place);
    queuedEditHears(BOT, "and eggs");
    await started;
    assert.deepEqual(callSent, [{ text: "and eggs", attachments: [] }]);
    settleTypedText(promptId, "admitted");
    assert.equal(edit(), undefined);
    assert.ok(!calls.some((url) => url.includes("/history/")), "the original stays in the chat");
  });
  test(`already picked up (${name}): Cancel never queues newly added files`, async () => {
    inCall();
    answer = refusal;
    const started = startQueuedEdit(message(), BOT, USER, place);
    queuedEditHears(BOT, "follow up");
    await started;
    settleTypedText(promptId, "refused");
    assert.equal(edit()?.phase, "editing");
    useQueuedEdits.getState().patch(KEY, { attachments: [photo] });
    keepOriginalQueued(KEY);
    assert.equal(edit(), undefined);
    assert.deepEqual(sent, []);
    assert.equal(callSent.length, 1);
  });
  test(`already picked up (${name}) with nothing added sends nothing`, async () => {
    answer = refusal;
    await startQueuedEdit(message(), BOT, USER, place);
    assert.equal(edit(), undefined);
    assert.deepEqual(sent, []);
  });
}

test("a take-back refused because the turn is over counts as picked up when the bot had read it", async () => {
  inCall();
  answer = () => {
    useQueuedSteers.getState().lifecycle({ message_id: "m1", bot_id: BOT, user_id: USER, state: "completed" });
    return json({ detail: "turn is not running" }, 409);
  };
  const started = startQueuedEdit(message(), BOT, USER, steer);
  queuedEditHears(BOT, "and eggs");
  await started;
  assert.deepEqual(callSent.map((s) => s.text), ["and eggs"]);
  assert.equal(getChatDraft(BOT), "");
});

test("a failed take-back leaves the message queued and what was said in the box", async () => {
  inCall();
  answer = () => { throw new Error("offline"); };
  const started = startQueuedEdit(message(), BOT, USER, steer);
  queuedEditHears(BOT, "and eggs");
  await started;
  assert.equal(edit(), undefined);
  assert.equal(getChatDraft(BOT), "and eggs");
  assert.equal(callSent.length, 0);
});

test("a send that may have arrived keeps its id when tried again, and closes if it shows up", async () => {
  await startQueuedEdit(message(), BOT, USER, steer);
  sendResult = ({ onNotSent }) => onNotSent("Connection lost.", false);
  await finishQueuedEdit(KEY);
  assert.deepEqual([edit()?.phase, edit()?.unsure], ["editing", true]);
  await finishQueuedEdit(KEY);
  assert.equal(sent[1]!.id, sent[0]!.id, "the server drops the second copy");
  useChatStore.getState().appendMessages(BOT, [message({ id: sent[0]!.id })]);
  setQueuedEditText(KEY, "buy bread");
  settleArrivedEdits();
  assert.ok(edit(), "different words are not the ones that arrived");
  setQueuedEditText(KEY, "buy milk");
  settleArrivedEdits();
  assert.equal(edit(), undefined);
});

test("after a reload the words are still there, and a held message is still taken back", async () => {
  await startQueuedEdit(message(), BOT, USER, steer);
  setQueuedEditText(KEY, "buy oat milk");
  assert.match(saved.get("bawthub-queued-edits")!, /buy oat milk/);
  useQueuedEdits.getState().patch(KEY, { phase: "sending" });
  resumeQueuedEdits();
  assert.deepEqual([edit()?.phase, edit()?.unsure, edit()?.text], ["editing", true, "buy oat milk"]);
  useQueuedEdits.getState().patch(KEY, { phase: "holding" });
  resumeQueuedEdits();
  await settle();
  assert.equal(edit()?.phase, "editing");
});

test("a second window reopening a send in flight does not leave it open once it is accepted", async () => {
  await startQueuedEdit(message(), BOT, USER, steer);
  sendResult = () => resumeQueuedEdits();
  await finishQueuedEdit(KEY);
  assert.equal(edit(), undefined);
});

test("without the bot's chat open nothing is lost", async () => {
  await startQueuedEdit(message(), BOT, USER, steer);
  registerQueuedEditSender(BOT, async () => {})();
  await finishQueuedEdit(KEY);
  assert.equal(edit()?.phase, "editing");
});

test("messages still uploading, or whose images were never stored, offer no Edit", () => {
  assert.equal(canEditQueued(message()), true);
  assert.equal(canEditQueued(message({ uploading: true })), false);
  assert.equal(canEditQueued(message({ imageDataUrls: ["data:image/png;base64,AA"] })), false);
  assert.equal(canEditQueued(message({ attachments: [{ assetId: "x", kind: "image", inline: true }] })), false);
});

for (const [name, place, repeat] of [["in a running turn", steer, false], ["as its own next turn", delivery, false],
  ["as its own next turn, on a retry", delivery, true]] as const) {
  test(`TASK-4901: Edit opens with what another window added to a message queued ${name}`, async () => {
    useChatStore.getState().setMessages(BOT, [message()]); // this window hasn't heard of it
    const row = { ok: true, user_text: "buy milk\n\nand eggs", user_attachments: [{ asset_id: "asset-9", mime_type: "image/png",
      urls: { thumb: "/v1/uploads/asset-9/thumb", preview: "/v1/uploads/asset-9/preview", original: "/v1/uploads/asset-9" } }] };
    answer = (url) => repeat && url.endsWith("/cancel")
      ? json({ detail: "Delivery in state CANCELLED cannot be cancelled" }, 409) : json(row);
    await startQueuedEdit(message(), BOT, USER, place);
    assert.deepEqual([edit()?.phase, edit()?.text, edit()?.original], ["editing", row.user_text, row.user_text]);
    await finishQueuedEdit(KEY);
    assert.deepEqual(sent.map(({ text, assets }) => ({ text, assets })), [{ text: row.user_text, assets: ["asset-9"] }]);
  });
}

test("TASK-4901: Edit opens with what joined the message meanwhile, and keeps what was said since", async () => {
  const store = useChatStore.getState();
  store.setMessages(BOT, [message()]);
  let release: (r: Response) => void = () => {};
  answer = (url) => (url.includes("cancel") ? new Promise((resolve) => { release = resolve; }) : json({}));
  inCall();
  const started = startQueuedEdit(message(), BOT, USER, steer);
  queuedEditHears(BOT, "and jam");
  absorbJoined(BOT, "m1", ["m2"], { content: "buy milk\n\nand eggs", attachments: [photo] });
  release(json({ ok: true }));
  await started;
  assert.deepEqual([edit()?.phase, edit()?.text, edit()?.original, edit()?.attachments.length], ["editing", "buy milk\n\nand eggs and jam", "buy milk\n\nand eggs", 1]);
});
