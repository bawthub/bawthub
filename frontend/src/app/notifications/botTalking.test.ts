import assert from "node:assert/strict";
import test from "node:test";

import { handleInterBotDelivery, resetInterBotDeliveryTracking } from "../chat/unifiedInterBotDeliveryHandler";
import type { InterBotDeliveryEvent } from "../chat/unifiedEventTypes";
import { reconcileBotTalking } from "./reconcileBotTalking";
import { BOT_RELAY_PULSE_MS, selectTalking, useBotRelayPulses } from "./useBotRelayPulses";

/** TASK-2512: the sender's typing bubble follows its open deliveries. */
function event(status: InterBotDeliveryEvent["status"]): InterBotDeliveryEvent {
  return {
    _type: "inter_bot_delivery", delivery_id: "delivery-710", status,
    sender_bot_id: "loopy", target_bot_id: "snark", bot_id: "loopy", user_id: "operator",
    turn_id: "turn-delivery-710", attempt_count: 1, reply_mode: "async", session_policy: "continue",
    task_id: "TASK-700", ts: 1,
  };
}

function reset() {
  resetInterBotDeliveryTracking();
}

test("talking bubble: an async send only flashes, even while it queues behind a busy target (TASK-2521)", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  reset();
  useBotRelayPulses.getState().reset();
  const talking = () => selectTalking("loopy")(useBotRelayPulses.getState());

  handleInterBotDelivery(event("QUEUED"));
  assert.equal(talking(), true, "the send flashes the bubble");
  assert.equal(selectTalking("snark")(useBotRelayPulses.getState()), false, "only the sender talks");
  t.mock.timers.tick(BOT_RELAY_PULSE_MS);
  assert.equal(talking(), false, "an idle sender stops talking though its message is still queued");
  handleInterBotDelivery({ ...event("QUEUED"), attempt_count: 2 });
  handleInterBotDelivery(event("DISPATCHING"));
  assert.equal(talking(), false, "later lifecycle events do not reopen it");

  reset();
  useBotRelayPulses.getState().reset();
  handleInterBotDelivery(event("QUEUED"));
  handleInterBotDelivery(event("CANCELLED"));
  assert.equal(talking(), false, "a cancel clears the flash at once");
  useBotRelayPulses.getState().reset();
});

test("talking bubble: a waited send holds until the reply; failure and cancel clear it (TASK-2512)", () => {
  const talking = () => selectTalking("loopy")(useBotRelayPulses.getState());
  reset();
  useBotRelayPulses.getState().reset();
  const waited = (status: InterBotDeliveryEvent["status"]) => ({ ...event(status), reply_mode: "waited" as const });
  handleInterBotDelivery(waited("QUEUED"));
  handleInterBotDelivery(waited("DISPATCHING"));
  assert.equal(talking(), true, "the sender is still waiting for the reply");
  handleInterBotDelivery(waited("DELIVERED"));
  assert.equal(talking(), false);

  for (const end of ["FAILED", "CANCELLED"] as const) {
    reset();
    useBotRelayPulses.getState().reset();
    handleInterBotDelivery(waited("QUEUED"));
    handleInterBotDelivery(waited(end));
    assert.equal(talking(), false, end);
  }
});

test("talking bubble: stays up until the last of a bot's open sends settles (TASK-2512)", () => {
  reset();
  useBotRelayPulses.getState().reset();
  const talking = () => selectTalking("loopy")(useBotRelayPulses.getState());
  const first = (status: InterBotDeliveryEvent["status"]) => ({ ...event(status), reply_mode: "waited" as const });
  const second = (status: InterBotDeliveryEvent["status"]) => ({ ...first(status), delivery_id: "delivery-711" });
  handleInterBotDelivery(first("QUEUED"));
  handleInterBotDelivery(second("QUEUED"));
  handleInterBotDelivery(first("DELIVERED"));
  assert.equal(talking(), true);
  handleInterBotDelivery(second("DELIVERED"));
  assert.equal(talking(), false);
});

test("talking bubble: resync settles deliveries that finished while disconnected (TASK-2512)", async () => {
  reset();
  useBotRelayPulses.getState().reset();
  const store = useBotRelayPulses.getState();
  store.talk("done-async", "loopy");
  store.talk("open-waited", "al");
  store.talk("lookup-fails", "nova");
  const rows: Record<string, unknown> = {
    "done-async": { status: "DISPATCHING", reply_mode: "async" },
    "open-waited": { status: "DISPATCHING", reply_mode: "waited" },
  };
  const fetchImpl = (async (url: string) => {
    const id = decodeURIComponent(String(url).split("/").pop()!);
    return id in rows ? new Response(JSON.stringify(rows[id])) : new Response("", { status: 404 });
  }) as typeof fetch;
  await reconcileBotTalking(fetchImpl);
  assert.deepEqual(Object.keys(useBotRelayPulses.getState().talking).sort(), ["lookup-fails", "open-waited"]);
  useBotRelayPulses.getState().reset();
});

test("talking bubble: a stale resync snapshot never hushes a newer reopened delivery (TASK-2512)", async () => {
  reset();
  useBotRelayPulses.getState().reset();
  const talking = () => selectTalking("loopy")(useBotRelayPulses.getState());
  const waited = (status: InterBotDeliveryEvent["status"]) => ({ ...event(status), reply_mode: "waited" as const });
  handleInterBotDelivery({ ...waited("QUEUED"), revision: 1 });
  let release!: (response: Response) => void;
  const fetchImpl = (() => new Promise<Response>((resolve) => { release = resolve; })) as typeof fetch;
  const pending = reconcileBotTalking(fetchImpl);
  // While the lookup is out, the live stream moves the delivery on.
  handleInterBotDelivery({ ...waited("DISPATCHING"), revision: 2 });
  assert.equal(talking(), true);
  release(new Response(JSON.stringify({ status: "CANCELLED", reply_mode: "waited", revision: 1 })));
  await pending;
  assert.equal(talking(), true, "the live event is newer than the snapshot");
  useBotRelayPulses.getState().reset();
});
