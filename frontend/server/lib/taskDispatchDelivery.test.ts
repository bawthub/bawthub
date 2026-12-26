import assert from "node:assert/strict";
import test from "node:test";
import { acceptedDispatchDelivery, completedChatResponseText, isAmbiguousCompletionStatus, submitTaskDispatchDelivery, taskDispatchDeliveryBody, progressedTaskDispatchDelivery, type TaskDispatchDeliveryReceipt } from "./taskDispatchDelivery";

const receipt: TaskDispatchDeliveryReceipt = {
  deliveryId: "delivery-1", triggerMessageId: "message-1", botId: "snark", userId: "operator", status: "queued",
};
const delivery = {
  delivery_id: "delivery-1", user_message_id: "message-1", target_bot_id: "snark",
  author: { entity_type: "user", entity_id: "operator" }, status: "DELIVERED",
};

test("only a nonempty completed answer can settle a task", () => {
  assert.equal(completedChatResponseText({ choices: [{ message: { content: "Done." } }] }), "Done.");
  for (const body of [null, {}, { choices: [] }, { choices: [{ message: {} }] },
    { choices: [{ message: { content: "  " } }] }, { choices: [{ message: { content: 42 } }] },
    { object: "chat.completion.queued", choices: [{ message: {} }] },
    { choices: [{ message: { content: "Half an ans" }, finish_reason: "length" }] },
    { choices: [{ message: { content: "Half an ans" }, finish_reason: "cancelled" }] }]) {
    assert.equal(completedChatResponseText(body), null);
  }
});

test("proxy and timeout responses cannot safely release an accepted dispatch", () => {
  for (const status of [408, 429, 499, 500, 502, 503, 504]) assert.equal(isAmbiguousCompletionStatus(status), true);
  for (const status of [400, 401, 403, 404, 409, 422]) assert.equal(isAmbiguousCompletionStatus(status), false);
});

test("only the exact terminal delivery settles a task dispatch receipt", () => {
  assert.equal(progressedTaskDispatchDelivery(receipt, { ...delivery, status: "QUEUED" }), null);
  assert.deepEqual(progressedTaskDispatchDelivery(receipt, { ...delivery, status: "DISPATCHING" }), { ...receipt, status: "started" });
  assert.deepEqual(progressedTaskDispatchDelivery(receipt, delivery), { ...receipt, status: "delivered" });
  for (const mismatch of [
    { delivery_id: "delivery-2" }, { user_message_id: "message-2" },
    { target_bot_id: "loopy" }, { author: { entity_type: "user", entity_id: "other" } },
    { author: { entity_type: "bot", entity_id: "operator" } },
  ]) assert.equal(progressedTaskDispatchDelivery(receipt, { ...delivery, ...mismatch }), null);
  assert.equal(progressedTaskDispatchDelivery({ ...receipt, status: "delivered" }, delivery), null);
});

test("one validator: a 202 delivery is only a receipt bound to its trigger, bot and user", () => {
  const ack = { ...delivery, status: "QUEUED", success: true, author: { entity_type: "user", entity_id: "picked-user" } };
  const accept = (status: number, body: unknown, trigger = "message-1") =>
    acceptedDispatchDelivery(status, body, "snark", "picked-user", trigger, "manual");
  assert.deepEqual(accept(202, ack), { ...receipt, userId: "picked-user", origin: "manual" });
  assert.equal(accept(202, { ...ack, user_message_id: undefined }), null);
  assert.equal(accept(202, { ...ack, delivery_id: 7 }), null);
  assert.equal(accept(202, { ...ack, success: false }), null);
  assert.equal(accept(202, { ...ack, target_bot_id: "loopy" }), null);
  assert.equal(accept(202, { ...ack, author: { entity_type: "bot", entity_id: "picked-user" } }), null);
  assert.equal(accept(200, ack), null);
  assert.equal(accept(202, ack, "another-message"), null);
  // The retired chat-completions receipt is not a delivery.
  assert.equal(accept(202, { object: "chat.completion.queued", delivery_id: "delivery-1", user_message_id: "message-1", turn_id: "t" }), null);
});

test("a dispatch delivery pins its trigger and thread and never steers", () => {
  const body = taskDispatchDeliveryBody({
    botId: "snark", userId: "operator", triggerMessageId: "message-1", message: "do it",
    origin: "manual", sessionId: "session-1", taskShortId: "TASK-1", projectId: "project-1",
  });
  assert.deepEqual(body, {
    sender_bot_id: "snark", target_bot_id: "snark", author_entity_type: "user", author_entity_id: "operator",
    message: "do it", raw_message: true, augment_memory: false, user_message_id: "message-1",
    prefer_steer: false, session_policy: "continue", session_id: "session-1", task_id: "TASK-1", project_id: "project-1",
  });
  const bare = taskDispatchDeliveryBody({ botId: "snark", userId: "operator", triggerMessageId: "m", message: "x", origin: "manual" });
  for (const key of ["session_id", "task_id", "project_id", "idempotency_key"]) assert.equal(key in bare, false, key);
});

test("submission outcomes: only a pre-admission refusal is definite or a chat-bot fallback", async () => {
  const req = { botId: "snark", userId: "operator", triggerMessageId: "message-1", message: "x", origin: "manual" as const };
  const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const kind = async (status: number, body: unknown) => (await submitTaskDispatchDelivery("http://llm", req, { fetchImpl: answer(status, body) })).kind;
  assert.equal(await kind(422, { detail: { error: "target_not_durable" } }), "not_durable");
  assert.equal(await kind(422, { detail: "session_id requires prefer_steer=false" }), "rejected");
  assert.equal(await kind(404, { detail: { error: "session_not_found" } }), "rejected");
  assert.equal(await kind(403, { detail: { error: "privileged_field" } }), "rejected");
  for (const status of [409, 429, 500, 503, 200]) assert.equal(await kind(status, {}), "uncertain", String(status));
  assert.equal(await kind(202, { delivery_id: "d" }), "uncertain");
  const thrown = (async () => { throw new Error("reset"); }) as unknown as typeof fetch;
  assert.equal((await submitTaskDispatchDelivery("http://llm", req, { fetchImpl: thrown })).kind, "uncertain");
});

test("failure and cancellation record the delivery result, not a fabricated task outcome", () => {
  assert.deepEqual(progressedTaskDispatchDelivery(receipt, { ...delivery, status: "FAILED", last_error: "Bridge stopped" }),
    { ...receipt, status: "failed", reason: "Bridge stopped" });
  assert.deepEqual(progressedTaskDispatchDelivery(receipt, { ...delivery, status: "CANCELLED" }),
    { ...receipt, status: "cancelled", reason: "Delivery cancelled." });
});

test("TASK-2927: an automated notice is System's, never the owner's", () => {
  const req = { botId: "snark", userId: "operator", triggerMessageId: "m", message: "x", origin: "manual" as const, systemNotice: true };
  const body = taskDispatchDeliveryBody(req);
  assert.equal(body.sender_bot_id, "system");
  assert.equal(body.target_bot_id, "snark");
  assert.equal(body.author_entity_type, "bot");
  assert.equal(body.author_entity_id, "system");
  assert.equal(body.owner_user_id, "operator");
  const row = (author: { entity_type: string; entity_id: string }, owner = "operator") => ({ success: true, delivery_id: "d1", user_message_id: "m", target_bot_id: "snark", author, owner_user_id: owner });
  // Codex: a notice that reached another owner's chat is not this one's receipt.
  assert.equal(acceptedDispatchDelivery(202, row({ entity_type: "bot", entity_id: "system" }, "someone-else"), "snark", "operator", "m", "manual", true), null);
  assert.ok(acceptedDispatchDelivery(202, row({ entity_type: "bot", entity_id: "system" }), "snark", "operator", "m", "manual", true));
  assert.equal(acceptedDispatchDelivery(202, row({ entity_type: "user", entity_id: "operator" }), "snark", "operator", "m", "manual", true), null);
  assert.equal(acceptedDispatchDelivery(202, row({ entity_type: "bot", entity_id: "system" }), "snark", "operator", "m", "manual"), null);
});

test("TASK-3136: a bot's card assignment reads as that bot, in the owner's chat", () => {
  const body = taskDispatchDeliveryBody({ botId: "snark", userId: "operator", triggerMessageId: "m", message: "x", origin: "handoff", authorBotId: "nyx" });
  assert.equal(body.sender_bot_id, "nyx");
  assert.equal(body.target_bot_id, "snark");
  assert.equal(body.author_entity_type, "bot");
  assert.equal(body.author_entity_id, "nyx");
  assert.equal(body.owner_user_id, "operator");
  const row = (author: { entity_type: string; entity_id: string }, owner = "operator") => ({ success: true, delivery_id: "d1", user_message_id: "m", target_bot_id: "snark", author, owner_user_id: owner });
  assert.ok(acceptedDispatchDelivery(202, row({ entity_type: "bot", entity_id: "nyx" }), "snark", "operator", "m", "handoff", false, "nyx"));
  assert.equal(acceptedDispatchDelivery(202, row({ entity_type: "bot", entity_id: "nyx" }, "someone-else"), "snark", "operator", "m", "handoff", false, "nyx"), null);
  assert.equal(acceptedDispatchDelivery(202, row({ entity_type: "user", entity_id: "operator" }), "snark", "operator", "m", "handoff", false, "nyx"), null);
  // A person's assignment stays theirs.
  const person = taskDispatchDeliveryBody({ botId: "snark", userId: "operator", triggerMessageId: "m", message: "x", origin: "handoff" });
  assert.equal(person.author_entity_type, "user");
  assert.equal(person.author_entity_id, "operator");
  assert.equal(person.owner_user_id, undefined);
});

test("TASK-3261: a card handoff is marked as a card event; other dispatches are not", () => {
  const handoff = taskDispatchDeliveryBody({ botId: "snark", userId: "operator", triggerMessageId: "m", message: "x", origin: "handoff", taskShortId: "TASK-1" });
  assert.deepEqual(handoff.metadata, { card_event: "handoff" });
  const manual = taskDispatchDeliveryBody({ botId: "snark", userId: "operator", triggerMessageId: "m", message: "x", origin: "manual", taskShortId: "TASK-1" });
  assert.equal("metadata" in manual, false);
});
