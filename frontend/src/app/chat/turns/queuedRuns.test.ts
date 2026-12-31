import assert from "node:assert/strict";
import test from "node:test";

import { foldedLine, queuedRuns, useQueuedFolds } from "./queuedRuns";
import { queuedRunLabel } from "./queuedWaitReason";
import type { Message } from "../messageTypes";
import type { QueuedDelivery } from "./ordinaryQueuedDeliveries";

const msg = (id: string, extra: Partial<Message> = {}) => ({ id, role: "user", content: id, ...extra }) as Message;
const waits = (extra: Partial<QueuedDelivery> = {}): QueuedDelivery =>
  ({ botId: "bot-a", deliveryId: "d", state: "queued", waitReason: { kind: "turn_running", gate: null }, fromOther: true, ...extra });
const runs = (timeline: Message[], tail: Message[], held: Record<string, QueuedDelivery>) =>
  Object.fromEntries(queuedRuns(timeline, tail, held, "bot-a"));

test("each message in the queue has its own row, whoever wrote it, attachments included", () => {
  const tail = [msg("b1"), msg("mine"), msg("b2"), msg("pic", { imageDataUrls: ["data:,"] })];
  assert.deepEqual(
    runs([msg("u1"), ...tail], tail, { b1: waits(), mine: waits({ fromOther: undefined }), b2: waits({ state: "cancelling" }), pic: waits() }),
    { b1: 1, mine: 1, b2: 1, pic: 1 },
  );
});

test("a failed or cancelled one isn't waiting", () => {
  const tail = [msg("a"), msg("b")];
  assert.deepEqual(runs(tail, tail, { a: waits({ state: "failed" }), b: waits({ state: "cancelled" }) }), {});
});

test("one sent on with Send now says so itself, so it leaves its neighbours' label", () => {
  const held = { s1: waits({ steering: true }), s2: waits({ steering: true }), s3: waits({ steering: true }) };
  assert.deepEqual(Object.fromEntries(queuedRuns([msg("s1"), msg("s2"), msg("s3")], [], held, "bot-a", { s2: {} })), { s1: 1, s3: 1 });
});

test("one starting now isn't waiting; one going into the running turn is, inside its reply too", () => {
  const held = { now: waits(), s1: waits({ steering: true }), s2: waits({ steering: true }), s3: waits({ steering: true }) };
  assert.deepEqual(runs([msg("now")], [], held), {});
  assert.deepEqual(runs([msg("s1", { interruptContentOffset: 4 }), msg("s2", { interruptContentOffset: 4 }), msg("s3", { interruptContentOffset: 90 })], [], held),
    { s1: 0, s2: 2, s3: 1 });
});

test("a prompt that draws no bubble never takes the label with it", () => {
  const tail = [msg("b1"), msg("hidden", { scheduler: { for_user: true } as Message["scheduler"] })];
  assert.deepEqual(runs(tail, tail, { b1: waits(), hidden: waits() }), { b1: 1 });
});

test("another bot's queue leaves this chat alone", () => {
  assert.deepEqual(runs([msg("b1")], [msg("b1")], { b1: waits({ botId: "bot-b" }) }), {});
});

test("the label counts its run", () => {
  assert.equal(queuedRunLabel("Queued · sends when Ada's turn ends", 1), "Queued · sends when Ada's turn ends");
  assert.equal(queuedRunLabel("Queued · sends when Ada's turn ends", 4), "4 queued · sends when Ada's turn ends");
  assert.equal(queuedRunLabel("Held · system is frozen", 2), "2 held · system is frozen");
});

test("the folded line starts with what the sender said", () => {
  assert.equal(foldedLine("Message from bot 'ada': The **build** passed.\n\nNo errors.", "ada"), "The build passed. No errors.");
  assert.equal(foldedLine("Backup finished.", null), "Backup finished.");
});

test("merged messages fold to their count and the first one's start", () => {
  const merged = (intro: string) => [intro, "--- 1/3 · delivery delivery-a1 ---\nMessage from bot 'ada': Build passed.",
    "--- 2/3 · delivery delivery-b2 ---\nMessage from bot 'bo': Tests passed."].join("\n\n");
  assert.match(foldedLine(merged("[Inbox: 3 messages arrived.]"), "ada"), /^3 messages: Build passed\./);
  assert.match(foldedLine(merged("An edited, much longer intro. ".repeat(40)), "ada"), /^3 messages: Build passed\./);
  // One message quoting a merged one is still one message.
  assert.match(foldedLine(`Message from bot 'bo': It read:\n${merged("")}`, "bo"), /^It read:/);
});

test("waiting again never folds a message the reader opened", () => {
  const folds = useQueuedFolds.getState();
  folds.waited("m1");
  assert.equal(useQueuedFolds.getState().open.m1, false);
  folds.setOpen("m1", true);
  folds.waited("m1");
  assert.equal(useQueuedFolds.getState().open.m1, true);
});
