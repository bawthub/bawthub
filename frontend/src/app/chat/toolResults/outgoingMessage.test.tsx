import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import ClaudeToolCallCard, { ClaudeToolBodyFullscreen } from "../ClaudeToolCallCard";
import { WrapContext } from "../toolBodies/ToolBodyLayout";
import { ToolRequest } from "./ToolRequestResponse";
import { DeliveryBody } from "./OpsBodies";
import { parseDelivery, deliveryLabel } from "./opsResults";
import { call, markup } from "./testRender";

const message = "  Exact outgoing text.\n\nSecond line <not markup> & punctuation.\n ";
const args = { sender_bot_id: "bot-a", target_bot_id: "bot-b", message };
const receipt = { delivery_id: "delivery-1", target_bot_id: "bot-b", status: "QUEUED", success: true, reply_mode: "async" };
const render = (result: unknown, argumentsValue: unknown = args, status: "completed" | "pending" | "interrupted" = "completed") =>
  markup(<DeliveryBody call={call("bots_send_message", result, argumentsValue, status)} expanded={false} fallback={<p>Fallback</p>} />);

test("queued acceptance leads with exact outgoing message, not Response or recipient Reply", () => {
  const html = render(receipt);
  assert.ok(html.includes("  Exact outgoing text.\n\nSecond line &lt;not markup&gt; & punctuation.\n "));
  assert.match(html, /whitespace-pre-wrap/);
  assert.doesNotMatch(html, /aria-label="Copy/);
  assert.ok(html.indexOf("Outgoing message") < html.indexOf("Delivery receipt"));
  assert.ok(html.indexOf("Delivery receipt") < html.indexOf('data-tool-request="1"'));
  assert.match(html, /Queued/);
  assert.doesNotMatch(html, />Response<|>Reply<|data-tool-request-full|>Fallback</);
  assert.match(html, />Raw</);
});

test("outgoing message survives result envelopes, unknown receipts, errors and no result", () => {
  for (const result of [
    receipt,
    JSON.stringify([{ type: "text", text: JSON.stringify(receipt) }]),
    { _meta: null, content: [{ type: "text", text: JSON.stringify(receipt) }] },
    { result: JSON.stringify(receipt) },
    { success: false, dispatched: false, error: "refused" },
    { success: false, dispatched: null, outcome: "uncertain", error: "timeout" },
    { batch_id: "batch-1", deliveries: [{ target: "bot-b", status: "QUEUED" }] },
    null,
    '{"cut off',
  ]) {
    const html = render(result);
    assert.match(html, /Outgoing message/);
    assert.ok(html.includes("  Exact outgoing text.\n\n"));
    assert.doesNotMatch(html, />Response<|>Fallback</);
  }
  for (const status of ["pending", "interrupted"] as const) {
    assert.match(render(null, { request: args }, status), /Outgoing message/);
  }
  const failed = call("bots_send_message", { ...receipt, success: false, error: "refused" }, args);
  assert.match(markup(<DeliveryBody call={{ ...failed, error: true }} expanded fallback={null} />), /Exact outgoing text/);
});

test("only a waited successful content field is an actual recipient reply", () => {
  assert.match(render({ ...receipt, status: "DELIVERED", reply_mode: "waited", content: "Actual recipient reply" }), />Reply<[\s\S]*Actual recipient reply/);
  assert.match(render({ ...receipt, reply_mode: undefined, mode: "waited", content: "Legacy reply" }), />Reply<[\s\S]*Legacy reply/);
  for (const result of [
    { ...receipt, content: "Not a reply" },
    { ...receipt, reply_mode: "waited", success: false, content: "Not a successful reply" },
  ]) assert.doesNotMatch(render(result), />Reply</);
  const acceptedTimeout = parseDelivery({ ...receipt, reply_mode: "waited", success: false, dispatched: true, error: "timeout" })!;
  assert.equal(deliveryLabel(acceptedTimeout), "Delivery issue");
});

test("long messages have an inline message-length disclosure, with Request still closed", () => {
  const long = `${"UnbrokenToken".repeat(100)}\nTAIL`;
  const html = render(receipt, { ...args, message: long });
  assert.match(html, /Show full message \(/);
  assert.doesNotMatch(html, /TAIL|data-tool-request-full/);
  const lines = render(receipt, { ...args, message: "line\n".repeat(20) });
  assert.match(lines, /Show full message/);
});

test("missing message is not reconstructed from receipt content; empty is distinguished", () => {
  assert.match(render({ ...receipt, content: "receipt content" }, { target_bot_id: "bot-b" }), /Message argument unavailable/);
  assert.doesNotMatch(render({ ...receipt, content: "receipt content" }, { target_bot_id: "bot-b" }), />Reply</);
  assert.match(render(receipt, { ...args, message: "" }), /Empty message/);
  assert.match(render(receipt, { ...args, message: " \n " }), /> \n <\/p>/);
});

test("TASK-3396: a bot-send card shows its wrap toggle and unclamped reply even before the chevron opens", () => {
  const waited = { ...receipt, status: "DELIVERED", reply_mode: "waited", content: "one\ntwo\nthree\nfour\nfive" };
  const html = markup(<ClaudeToolCallCard call={call("bots_send_message", waited, args)} defaultExpanded={false} groupViewLevel="preview" />);
  assert.match(html, /title="(Wrap lines|Scroll horizontally)"/);
  assert.match(html, /title="Fullscreen"/);
  assert.doesNotMatch(html, /line-clamp-4/);
});

test("TASK-3396: the Request summary line follows the card's wrap value", () => {
  const summary = (wrap: boolean) => markup(
    <WrapContext.Provider value={wrap}><ToolRequest args={args} /></WrapContext.Provider>,
  );
  assert.match(summary(true), /data-tool-request-summary="wrap"/);
  assert.doesNotMatch(summary(true), /truncate/);
  assert.match(summary(false), /data-tool-request-summary="line"/);
  assert.match(summary(false), /truncate/);
});

test("bare and namespaced bot-send tools route to outgoing content with fanout recipients", () => {
  for (const name of ["bots_send_message", "mcp__example__bots_send_message"]) {
    const c = { ...call("bots_send_message", receipt, { request: args }), name };
    assert.match(markup(<ClaudeToolBodyFullscreen call={c} />), /Outgoing message/);
  }
  const batch = render({ batch_id: "batch-1", deliveries: [] }, { sender_bot_id: "bot-a", targets: ["bot-b", "bot-c"], message: "Shared exact text" });
  assert.match(batch, /bot-b/);
  assert.match(batch, /bot-c/);
  assert.match(batch, /Shared exact text/);
  assert.doesNotMatch(batch, />Response<|>Reply</);
});
