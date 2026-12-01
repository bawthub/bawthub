import assert from "node:assert/strict";
import test from "node:test";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { useQueuedSteers } from "./queuedSteers";

test("unified SSE lifecycle advances the exact pending user bubble", () => {
  const id = "12345678-0000-4000-8000-000000000abc";
  const store = useQueuedSteers.getState();
  store.begin(id, { botId: "caid", userId: "operator", turnId: "turn-one" });
  store.accepted(id, true);
  dispatchUnifiedEvent(JSON.stringify({
    _type: "steer_lifecycle", bot_id: "caid", user_id: "operator",
    message_id: id, state: "started",
  }));
  assert.equal(useQueuedSteers.getState().messages[id]?.state, "started");
  store.remove(id);
});
