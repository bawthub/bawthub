import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { RelayDeliveryControls } from "./RelayDeliveryControls";
import type { NotificationRelay } from "@/lib/notifications/useNotificationStore";

function markup(relay: NotificationRelay, actionable = true) {
  return renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(RelayDeliveryControls, { relay, actionable })));
}

const base: NotificationRelay = {
  from: "al", to: "snark", phase: "failed", deliveryId: "delivery-1", retryable: true,
};

test("failed receipt offers explicit retry and warns about repeated tool effects", () => {
  const html = markup({ ...base, reason: "Target unavailable" });
  assert.match(html, /Retry delivery/);
  assert.match(html, /may have already run some tools/);
  assert.match(html, /Reason: Target unavailable/);
  assert.match(html, /href="\/chat\/snark"/);
  assert.match(html, /min-h-11/);
});

test("a failed turn the bot had started is not called undelivered (TASK-4468)", () => {
  assert.match(markup(base), /Not delivered/);
  const html = markup({ ...base, failedAfterStart: true });
  assert.match(html, /Delivered, but the bot’s turn failed/);
  assert.doesNotMatch(html, /Not delivered/);
});

test("queued can cancel but an in-flight turn cannot be cancelled by this control", () => {
  assert.match(markup({ ...base, phase: "queued" }), /Cancel queued/);
  const inFlight = markup({ ...base, phase: "working" });
  assert.doesNotMatch(inFlight, /Cancel queued|Retry delivery/);
  assert.match(inFlight, /separate turn/);
});

test("async handoff receipt does not claim the target finished", () => {
  const html = markup({ ...base, phase: "handoff", replyMode: "async", deliveryMode: "turn" });
  assert.match(html, /Handed off · bot is processing separately/);
  assert.doesNotMatch(html, /Delivered|completed|Cancel queued|Retry delivery/);
});

test("reset delivery fails closed without a retry button", () => {
  const html = markup({ ...base, retryable: false });
  assert.doesNotMatch(html, /Retry delivery/);
  assert.match(html, /Send a new message/);
});

test("active-turn delivery does not pretend the bot completed", () => {
  const html = markup({ ...base, phase: "sent", deliveryMode: "steer" });
  assert.match(html, /reply still in progress/);
});
