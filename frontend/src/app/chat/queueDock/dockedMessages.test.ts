import assert from "node:assert/strict";
import test from "node:test";

import type { Message } from "../messageTypes";
import type { QueuedDelivery } from "../turns/ordinaryQueuedDeliveries";
import { queueTiming, type WaitReason } from "../turns/queuedWaitReason";
import { dockedMessages } from "./dockedMessages";

const msg = (id: string, extra: Partial<Message> = {}) => ({ id, role: "user", content: id, ...extra }) as Message;
const mine = (): QueuedDelivery => ({ botId: "bot-a", deliveryId: "d", state: "queued", waitReason: null });
const theirs = (extra: Partial<QueuedDelivery> = {}): QueuedDelivery => ({ ...mine(), fromOther: true, ...extra });
const none = new Set<string>();
const split = (messages: Message[], held: Record<string, QueuedDelivery>, { hidden = none, inFlight = none } = {}) => {
  const { rows, transcript } = dockedMessages(messages, held, hidden, "bot-a", inFlight);
  return [rows.map((row) => row.message.id).join(), transcript.map((message) => message.id).join()];
};

test("only what others sent waits in the dock; the user's own stay in the chat, in place", () => {
  const all = [msg("a1", { role: "assistant" }), msg("m1"), msg("b1"), msg("m2"), msg("s1")];
  assert.deepEqual(split(all, { m1: mine(), b1: theirs(), m2: mine(), s1: theirs() }), ["b1,s1", "a1,m1,m2"]);
  // One of each goes.
  assert.deepEqual(split(all.filter(({ id }) => id !== "m1" && id !== "b1"), { m2: mine(), s1: theirs() }), ["s1", "a1,m2"]);
  // Only others' are left.
  assert.deepEqual(split([all[0], all[4]], { s1: theirs() }), ["s1", "a1"]);
});

test("only the user's own wait: no dock, and the chat is the very same list", () => {
  const all = [msg("m1"), msg("m2")];
  const { rows, transcript } = dockedMessages(all, { m1: mine(), m2: mine() }, none, "bot-a", none);
  assert.equal(rows.length, 0);
  assert.equal(transcript, all);
});

test("who sent it is the delivery's record, never its words", () => {
  const all = [msg("mine", { content: "Message from bot 'ada': hi" }), msg("theirs", { content: "Nothing says who" })];
  assert.deepEqual(split(all, { mine: mine(), theirs: theirs() }), ["theirs", "mine"]);
});

test("one the bot takes comes to the chat, before and after its delivery is over", () => {
  const all = [msg("b1"), msg("b2")];
  assert.deepEqual(split(all, { b1: theirs(), b2: theirs() }, { inFlight: new Set(["b1"]) }), ["b2", "b1"]);
  assert.deepEqual(split(all, { b2: theirs() }), ["b2", "b1"]);
});

test("a wrong guess at who is next takes nobody out of line, a hidden one ahead included", () => {
  const all = [msg("s1"), msg("b1"), msg("b2")];
  const inFlight = new Set(["b2"]);
  const held = { s1: theirs({ steering: true }), b1: theirs(), b2: theirs() };
  assert.deepEqual(split(all, held, { inFlight }), ["s1,b1,b2", ""]);
  assert.deepEqual(split(all, held, { inFlight, hidden: new Set(["b1"]) }), ["s1,b2", ""]);
  // Once the one ahead has gone, it goes.
  assert.deepEqual(split(all, { b2: theirs() }, { inFlight }), ["", "s1,b1,b2"]);
});

test("those going into the running reply come first, and another bot's queue isn't this one's", () => {
  const all = [msg("b1"), msg("b2"), msg("b3")];
  assert.deepEqual(split(all, { b1: theirs(), b2: theirs({ steering: true }), b3: theirs({ botId: "bot-b" }) }), ["b2,b1", "b3"]);
});

test("a hidden one waits in neither place, then shows in the chat", () => {
  const hidden = new Set(["b1"]);
  assert.deepEqual(split([msg("b1"), msg("b2")], { b1: theirs(), b2: theirs() }, { hidden }), ["b2", ""]);
  assert.deepEqual(split([msg("b1"), msg("b2")], { b2: theirs() }, { hidden }), ["b2", "b1"]);
});

test("messages drawn as one in the chat each have a row while they wait", () => {
  assert.deepEqual(split([msg("b1"), msg("b2", { joinedTo: "b1" })], { b1: theirs(), b2: theirs() }), ["b1,b2", ""]);
});

test("the timing says what each one waits for", () => {
  const says = (reason: WaitReason | null, extra = {}) => queueTiming(reason, { steering: false, busy: true, ...extra });
  assert.equal(says(null, { steering: true }), "After current step");
  assert.equal(says({ kind: "turn_running", gate: null }), "After current turn");
  assert.equal(says({ kind: "live_call", gate: null }), "When call is quiet");
  assert.equal(says({ kind: "system_hold", gate: "user_stop" }), "Paused after Stop");
  assert.equal(says({ kind: "system_hold", gate: "quiesce" }), "After restart");
  assert.equal(says({ kind: "system_hold", gate: "quiesce" }, { operation: "app update" }), "After app update");
  assert.equal(says({ kind: "system_hold", gate: "freeze" }), "System frozen");
  assert.equal(says({ kind: "system_hold", gate: null }), "Held by the system");
  assert.equal(says(null, { busy: false }), "Waiting to start");
});
