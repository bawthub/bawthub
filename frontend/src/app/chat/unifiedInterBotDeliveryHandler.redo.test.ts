import assert from "node:assert/strict";
import test from "node:test";

import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { handleInterBotDelivery, resetInterBotDeliveryTracking } from "./unifiedInterBotDeliveryHandler";
import type { InterBotDeliveryEvent } from "./unifiedEventTypes";

// TASK-1512: a sticky Failed relay settles once the same work is redone and delivered.

function event(status: InterBotDeliveryEvent["status"], overrides: Partial<InterBotDeliveryEvent> = {}): InterBotDeliveryEvent {
  return {
    _type: "inter_bot_delivery",
    delivery_id: "delivery-710",
    status,
    sender_bot_id: "loopy",
    target_bot_id: "snark",
    bot_id: "loopy",
    user_id: "operator",
    turn_id: "turn-delivery-710",
    attempt_count: 1,
    reply_mode: "async",
    session_policy: "continue",
    task_id: "TASK-700",
    ts: 1,
    ...overrides,
  };
}

const failed = (overrides: Partial<InterBotDeliveryEvent> = {}) => event("FAILED", { last_error: "upstream stall", ...overrides });
const redo = (overrides: Partial<InterBotDeliveryEvent> = {}) =>
  event("DELIVERED", { delivery_id: "delivery-redo", delivery_mode: "steer", ...overrides });
const liveKeys = () => useNotificationStore.getState().notifications.map((item) => item.dedupeKey);
const FAILED_KEY = "inter-bot-delivery:delivery-710";

function reset() {
  useNotificationStore.getState().clear();
  resetInterBotDeliveryTracking();
}

test("a delivered redo of the same task to the same target settles the failure, whoever sent it", () => {
  reset();
  handleInterBotDelivery(failed());
  handleInterBotDelivery(redo({ sender_bot_id: "rook" }));
  assert.deepEqual(liveKeys(), ["inter-bot-delivery:delivery-redo"]);
  assert.ok(useNotificationStore.getState().history.some((item) => item.relay?.phase === "failed"
    && item.relay?.deliveryId === "delivery-710"), "the failure receipt stays in history");
});

test("a redo still in flight does not settle the failure yet", () => {
  reset();
  handleInterBotDelivery(failed());
  handleInterBotDelivery(redo({ status: "DISPATCHING" }));
  assert.ok(liveKeys().includes(FAILED_KEY));
});

for (const [label, overrides] of [
  ["a different task", { task_id: "TASK-701" }],
  ["a different target", { target_bot_id: "codex" }],
  ["no task id", { task_id: undefined }],
  ["an uncertain steer", { steer_uncertain: { generation: 1, reason: "bridge restart" } }],
  ["a turn stopped after start", { delivery_mode: "turn", stopped_after_start: true }],
] as const) {
  test(`${label} on the later delivery keeps the failure live`, () => {
    reset();
    handleInterBotDelivery(failed());
    handleInterBotDelivery(redo(overrides as Partial<InterBotDeliveryEvent>));
    assert.ok(liveKeys().includes(FAILED_KEY));
  });
}

for (const [label, marker] of [
  ["uncertain", { steer_uncertain: { generation: 1, reason: "bridge restart" } }],
  ["stopped", { delivery_mode: "turn", stopped_after_start: true }],
] as const) {
  test(`a stale success snapshot of an ${label} redo does not settle the failure`, () => {
    reset();
    handleInterBotDelivery(failed());
    handleInterBotDelivery(redo({ revision: 5, ...marker } as Partial<InterBotDeliveryEvent>));
    handleInterBotDelivery(redo({ revision: 4 }));
    assert.ok(liveKeys().includes(FAILED_KEY));
  });
}

test("a replayed success already shown does not settle a newer failure", () => {
  reset();
  handleInterBotDelivery(redo({ revision: 3 }));
  handleInterBotDelivery(failed());
  handleInterBotDelivery(redo({ revision: 3 }));
  assert.ok(liveKeys().includes(FAILED_KEY));
});

test("a failure without a task id keeps today's behaviour", () => {
  reset();
  handleInterBotDelivery(failed({ task_id: undefined }));
  handleInterBotDelivery(redo({ task_id: undefined }));
  assert.ok(liveKeys().includes(FAILED_KEY));
});
