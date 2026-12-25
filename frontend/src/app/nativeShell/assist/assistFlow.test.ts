import assert from "node:assert/strict";
import test from "node:test";
import { createEarconPlayer, type Earcon } from "../earcons";
import { assistReducer, assistSnapshot, initialAssistState, type AssistEvent, type AssistState } from "./assistFlow";

const run = (events: AssistEvent[], from: AssistState = initialAssistState) => events.reduce(assistReducer, from);
const pick = (s: AssistState, ...keys: Array<keyof AssistState>) => Object.fromEntries(keys.map((k) => [k, s[k]]));

test("goes from the heard question to a spoken reply", () => {
  let s = run([{ type: "speech", state: "listening", text: "what's the" }]);
  assert.deepEqual(pick(s, "phase", "question"), { phase: "listening", question: "what's the" });
  s = run([{ type: "speech", state: "final", text: " what's the weather " }], s);
  assert.deepEqual(pick(s, "phase", "question"), { phase: "sending", question: "what's the weather" });
  s = run([{ type: "sent" }, { type: "voiceStart" }, { type: "voiceEnd" }], s);
  assert.equal(s.phase, "done");
});

test("a fast reply's voice can start before the send is confirmed", () => {
  const s = run([{ type: "speech", state: "final", text: "hi" }, { type: "voiceStart" }, { type: "sent" }, { type: "voiceEnd" }]);
  assert.equal(s.phase, "done");
});

test("sends once: a late speech result can't restart a sent question", () => {
  const s = run([{ type: "speech", state: "final", text: "hi" }, { type: "sent" }, { type: "speech", state: "final", text: "again" }]);
  assert.deepEqual(pick(s, "phase", "question"), { phase: "thinking", question: "hi" });
});

test("a question queued behind the bot's running turn keeps its identity and waits", () => {
  const s = run([{ type: "speech", state: "final", text: "hey how's it going" }, { type: "sent", messageId: "m1", queued: true }]);
  assert.deepEqual(pick(s, "phase", "queued", "messageId"), { phase: "thinking", queued: true, messageId: "m1" });
  assert.deepEqual(pick(run([{ type: "restart" }], s), "queued", "messageId"), { queued: false, messageId: null });
});

test("ends a reply without a voice when its text finishes", () => {
  assert.equal(run([{ type: "speech", state: "final", text: "hi" }, { type: "sent" }, { type: "replyEnd" }]).phase, "done");
});

test("reports recognizer and send failures in plain words", () => {
  assert.deepEqual(pick(run([{ type: "speech", state: "error", error: "no-match" }]), "phase", "error"), {
    phase: "error",
    error: "Didn't catch that.",
  });
  assert.equal(run([{ type: "speech", state: "final", text: "" }]).phase, "error");
  assert.deepEqual(pick(run([{ type: "speech", state: "final", text: "hi" }, { type: "sendFailed", message: "nope" }]), "phase", "error"), {
    phase: "error",
    error: "nope",
  });
  assert.equal(run([{ type: "speech", state: "final", text: "hi" }, { type: "sent" }, { type: "timeout" }]).phase, "error");
});

test("listens again after an error", () => {
  const s = run([{ type: "speech", state: "error", error: "no-match" }, { type: "restart" }, { type: "speech", state: "final", text: "hello" }]);
  assert.deepEqual(pick(s, "phase", "question"), { phase: "sending", question: "hello" });
});

test("Stop ends the reply and keeps the sheet open", () => {
  const s = run([{ type: "speech", state: "final", text: "hi" }, { type: "sent" }, { type: "voiceStart" }, { type: "stop" }]);
  assert.deepEqual(pick(s, "phase", "held"), { phase: "done", held: true });
  assert.equal(run([{ type: "stop" }, { type: "restart" }]).held, false);
});

test("sounds like a call: a closing tone, or a failed one", () => {
  const played: Earcon[] = [];
  const player = createEarconPlayer((e) => void played.push(e));
  for (const phase of ["listening", "sending", "thinking", "speaking", "done"] as const) player.update(assistSnapshot(phase));
  player.stop();
  assert.deepEqual(played.splice(0), ["connected", "ended"]);
  for (const phase of ["listening", "sending", "error"] as const) player.update(assistSnapshot(phase));
  player.stop();
  assert.deepEqual(played, ["connected", "failed"]);
});
