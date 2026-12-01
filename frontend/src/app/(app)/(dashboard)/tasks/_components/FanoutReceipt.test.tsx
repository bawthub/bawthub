// Render checks only. The outcome logic is tested in messageBots.test.ts,
// which the package test glob runs; this .tsx file runs by hand.
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FanoutReceipt } from "./FanoutReceipt";
import { BotChip } from "../../../../chat/BotChip";
import { deliveryOutcome, type FanoutDelivery, type FanoutResult } from "./messageBots";

const delivery = (slug: string): FanoutDelivery =>
  ({ target: slug, id: `d-${slug}`, status: "QUEUED", accepted: true, duplicate: false });
const skippedRow = { status: "CANCELLED", delivery_mode: "skipped", last_error: "not_needed:no_active_run" };
const steeredRow = { status: "DELIVERED", delivery_mode: "steer", last_error: null };
const chip = (slug: string) => <span>{slug}</span>;

test("receipt rows show the stored outcome per bot, never QUEUED", () => {
  const result: FanoutResult = { batchId: "b", dispatched: true, deliveries: [delivery("a1"), delivery("b1")], refused: [] };
  const html = renderToStaticMarkup(<FanoutReceipt result={result} settling={false} chip={chip}
    outcomes={{ "d-a1": deliveryOutcome(skippedRow, "steer_only"), "d-b1": deliveryOutcome(steeredRow, "steer_only") }} />);
  assert.match(html, /Steered 1 · Skipped 1 \(not running\)/);
  assert.match(html, /steered into running turn/);
  assert.match(html, /skipped: not running/);
  assert.doesNotMatch(html, /queued|Sent to/i);
});

test("bots the dialog left out show as not sent, apart from server skips", () => {
  const result: FanoutResult = { batchId: "b", dispatched: true, deliveries: [delivery("b1")], refused: [] };
  const html = renderToStaticMarkup(<FanoutReceipt result={result} settling={false} chip={chip}
    outcomes={{ "d-b1": deliveryOutcome(steeredRow, "steer_only") }} skipped={["a1", "a2"]} />);
  assert.match(html, /Steered 1 · Not sent to 2 \(not in a turn\)/);
  assert.equal(html.match(/not sent: not in a turn/g)?.length, 2);
});

test("BotChip shows the in-turn mark only when the bot is in a turn", () => {
  const on = renderToStaticMarkup(<BotChip name="b1" palette={null} showAvatar={false} inTurn />);
  const off = renderToStaticMarkup(<BotChip name="b1" palette={null} showAvatar={false} />);
  assert.match(on, /in turn/);
  assert.doesNotMatch(off, /in turn/);
});
