import assert from "node:assert/strict";
import test from "node:test";

import { foldedLine, useQueuedFolds, waitingMessages } from "./queuedRuns";
import type { Message } from "../messageTypes";
import type { QueuedDelivery } from "./ordinaryQueuedDeliveries";

const msg = (id: string, extra: Partial<Message> = {}) => ({ id, role: "user", content: id, ...extra }) as Message;
const waits = (extra: Partial<QueuedDelivery> = {}): QueuedDelivery =>
  ({ botId: "bot-a", deliveryId: "d", state: "queued", waitReason: { kind: "turn_running", gate: null }, ...extra });
const waiting = (tail: Message[], held: Record<string, QueuedDelivery>) => [...waitingMessages(tail, held)];

test("each message below the reply waits, attachments included; a failed or cancelled one doesn't", () => {
  const tail = [msg("a"), msg("pic", { imageDataUrls: ["data:,"] }), msg("b"), msg("c"), msg("d")];
  assert.deepEqual(waiting(tail, { a: waits(), pic: waits(), b: waits({ state: "cancelling" }), c: waits({ state: "failed" }), d: waits({ state: "cancelled" }) }), ["a", "pic", "b"]);
});

test("a prompt that draws no bubble has no label", () => {
  const tail = [msg("a"), msg("hidden", { scheduler: { for_user: true } as Message["scheduler"] })];
  assert.deepEqual(waiting(tail, { a: waits(), hidden: waits() }), ["a"]);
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
