import assert from "node:assert/strict";
import test from "node:test";
import type { ToolActivityCall } from "./activity/agentActivity";
import { interBotReplyCaption, interBotSendProgress, interBotSendReceipt, interBotAnswerUrl, isBotSendCall, resolveInterBotSendReceipt, shouldShowInterBotReply, type InterBotReplyView } from "./interBotReply";

const id = `delivery-${"a".repeat(32)}`;
const payload = { delivery_id: id, sender_bot_id: "al", target_bot_id: "loopy",
  status: "QUEUED", dispatched: true };
const call = (result: unknown, extras: Partial<ToolActivityCall> = {}): ToolActivityCall => ({
  key: "call-1", turnId: "turn-1", messageId: "msg-1", createdAt: "2026-10-17T00:00:00Z",
  index: 0, iteration: 0, name: "mcp__bawthub__bots_send_message", arguments: { sender_bot_id: "al" },
  result, status: "completed", ...extras,
});

test("finds the persisted async receipt in an MCP text-block envelope", () => {
  assert.deepEqual(interBotSendReceipt(call(JSON.stringify([{ type: "text", text: JSON.stringify(payload) }]))), {
    deliveryId: id, senderBotId: "al", targetBotId: "loopy", duplicate: false,
    replyMode: "async", answerReturned: false,
  });
});

test("waited receipt retains identity and knows its answer already returned", () => {
  assert.deepEqual(interBotSendReceipt(call({ ...payload, mode: "waited", success: true, content: "Bot answer" })), {
    deliveryId: id, senderBotId: "al", targetBotId: "loopy", duplicate: false,
    replyMode: "waited", answerReturned: true,
  });
  assert.equal(interBotSendReceipt(call({ ...payload, reply_mode: "waited", mode: "waited",
    success: false, in_flight: true, content: "" }))?.answerReturned, false);
  assert.equal(interBotSendReceipt(call({ ...payload, reply_mode: "waited", mode: "async" }))?.replyMode, "waited");
});

test("only a waited send labels the original tool as waiting for an answer", () => {
  assert.equal(interBotSendProgress(call(null, { status: "pending", arguments: {
    target_bot_id: "gavel", wait_for_reply: true,
  } })), "Waiting for gavel's answer…");
  assert.equal(interBotSendProgress(call(null, { status: "pending", arguments: {
    target_bot_id: "gavel", delivery: "when_idle",
  } })), "Sending to gavel…");
  assert.equal(interBotSendProgress(call(null, { status: "pending", arguments: {
    target_bot_id: "gavel", fire_and_forget: false,
  } })), "Waiting for gavel's answer…");
});

test("does not infer a send from another tool, arguments, failed calls, or invalid receipts", () => {
  assert.equal(interBotSendReceipt(call(payload, { name: "mcp__bawthub__bots_delivery_get" })), null);
  assert.equal(interBotSendReceipt(call({ status: "QUEUED" })), null);
  assert.equal(interBotSendReceipt(call(payload, { status: "pending" })), null);
  assert.equal(interBotSendReceipt(call(payload, { error: true })), null);
  assert.equal(interBotSendReceipt(call({ ...payload, delivery_id: "invalid" })), null);
  assert.equal(interBotSendReceipt(call({ ...payload, dispatched: false })), null);
  assert.equal(isBotSendCall(call(payload)), true);
});

test("only an answer returned by a waited send gets a Reply from card", () => {
  const asyncReceipt = interBotSendReceipt(call(payload))!;
  assert.equal(shouldShowInterBotReply(asyncReceipt), false);
  assert.equal(shouldShowInterBotReply({ ...asyncReceipt, replyMode: "waited" }), false);
  const returned = interBotSendReceipt(call({ ...payload, mode: "waited", success: true, content: "Bot answer" }))!;
  assert.equal(shouldShowInterBotReply(returned), true);
  assert.equal(shouldShowInterBotReply({ ...returned, duplicate: true }), false);
});

test("long waited results resolve from the persisted full result, not a cut-off preview", async () => {
  const full = JSON.stringify([{ text: JSON.stringify({ ...payload, content: "x".repeat(3000) }), type: "text" }]);
  const preview = full.slice(0, 2000);
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    return new Response(JSON.stringify({ record_id: 10, offset: 0, content: full,
      content_type: "application/json", total_chars: full.length, total_bytes: full.length,
      sha256: "hash", complete: true, next_offset: null }), { status: 200 });
  };
  try {
    const resolved = await resolveInterBotSendReceipt(call(preview, {
      resultMeta: { recordId: 10, available: true, complete: true,
        previewChars: preview.length, totalChars: full.length },
    }), "al", "operator");
    assert.equal(resolved?.deliveryId, id);
    assert.equal(requests.length, 1);
    assert.ok(requests[0]?.includes("bot_id=al"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("long waited results resolve when the sender omitted the optional sender_bot_id", async () => {
  // MCP infers the sender from the calling bot, so most sends omit the argument.
  // The full result is read under the tool record's owning bot, not a tool arg.
  const full = JSON.stringify([{ text: JSON.stringify({ ...payload, reply_mode: "waited",
    success: true, content: "x".repeat(3000) }), type: "text" }]);
  const preview = full.slice(0, 2000);
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    return new Response(JSON.stringify({ record_id: 11, offset: 0, content: full,
      content_type: "application/json", total_chars: full.length, total_bytes: full.length,
      sha256: "hash", complete: true, next_offset: null }), { status: 200 });
  };
  try {
    const resolved = await resolveInterBotSendReceipt(call(preview, {
      arguments: { target_bot_id: "loopy", wait_for_reply: true },
      resultMeta: { recordId: 11, available: true, complete: true,
        previewChars: preview.length, totalChars: full.length },
    }), "al", "operator");
    assert.equal(resolved?.answerReturned, true);
    assert.ok(resolved && shouldShowInterBotReply(resolved));
    assert.equal(requests.length, 1);
    assert.ok(requests[0]?.includes("bot_id=al"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("caption distinguishes sender wait from async recipient processing", () => {
  const receipt = interBotSendReceipt(call({ ...payload, reply_mode: "waited",
    mode: "waited", success: true, content: "SPLIT" }))!;
  const view: InterBotReplyView = {
    delivery_id: id, sender_bot_id: "al", target_bot_id: "loopy", status: "DISPATCHING",
    delivery_mode: "turn", reply_mode: "waited", reply_status: "pending",
    reply_text: null, target_message_id: null, target_session_id: null, last_error: null,
  };
  assert.equal(interBotReplyCaption(view, receipt, "Gavel"), "Checking Gavel's answer…");
  assert.equal(interBotReplyCaption({ ...view, status: "QUEUED" }, receipt, "Gavel"), "Queued for Gavel.");
  assert.equal(interBotReplyCaption(view, { ...receipt, replyMode: "async", answerReturned: false }, "Gavel"),
    "Gavel is processing this message.");
  assert.equal(interBotReplyCaption({ ...view, status: "DELIVERED", reply_status: "answered", reply_text: "SPLIT" },
    receipt, "Gavel"), null);
  assert.equal(interBotReplyCaption({ ...view, status: "DELIVERED", reply_status: "answered", reply_text: "SPLIT" },
    { ...receipt, answerReturned: false }, "Gavel"), null);
  assert.match(interBotReplyCaption({ ...view, status: "DELIVERED", delivery_mode: "steer",
    reply_status: "unattributed" }, receipt, "Gavel") ?? "", /No individual reply/);
});

test("reply lookup is tied to sender and viewer user", () => {
  const url = interBotAnswerUrl({ deliveryId: id, senderBotId: "al", targetBotId: "loopy", duplicate: false,
    replyMode: "async", answerReturned: false }, "operator");
  assert.match(url, /sender_bot_id=al/);
  assert.match(url, /user_id=operator/);
});

test("Codex records bots_send_message bare; it anchors a reply the same way (TASK-1984)", () => {
  const codexCall = call(JSON.stringify([{ type: "text", text: JSON.stringify(payload) }]), { name: "bots_send_message", provider: "codex" });
  assert.equal(isBotSendCall(codexCall), true);
  assert.equal(interBotSendReceipt(codexCall)?.deliveryId, id);
  assert.equal(interBotSendProgress(call(null, { name: "bots_send_message", status: "pending", arguments: { target_bot_id: "gavel" } })), "Sending to gavel…");
  assert.equal(isBotSendCall(call(JSON.stringify(payload), { name: "SendMessage" })), false);
});
