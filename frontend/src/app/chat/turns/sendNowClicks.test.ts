import assert from "node:assert/strict";
import test from "node:test";
import { handleInterBotDelivery, resetInterBotDeliveryTracking } from "../unifiedInterBotDeliveryHandler";
import type { InterBotDeliveryEvent } from "../unifiedEventTypes";
import { sendQueuedDeliveryNow } from "../sendQueuedDeliveryNow";
import { useChatStore } from "../useChatStore";
import { useOrdinaryQueuedDeliveries } from "./ordinaryQueuedDeliveries";
import { STILL_QUEUED, useSendNowClicks } from "./sendNowClicks";

Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
const held = { message_id: "m1", user_id: "user", session_id: null, text: "Build passed.", author: null };

/** The same delivery as a bot's message and as the user's own. */
for (const own of [false, true]) {
  const event = (status: InterBotDeliveryEvent["status"], over: Partial<InterBotDeliveryEvent> = {}): InterBotDeliveryEvent => ({
    _type: "inter_bot_delivery", delivery_id: "d1", status, sender_bot_id: own ? "user" : "ada", target_bot_id: "bot",
    bot_id: "bot", user_id: "user", attempt_count: 0, ts: 200, ordinary_chat: own,
    ...(own ? { user_message_id: "m1" } : status === "QUEUED" || status === "STEERING" ? { held_message: held } : {}), ...over,
  });
  const who = own ? "the user's own" : "a bot's";
  const click = () => useSendNowClicks.getState().clicks.m1;
  const queue = () => {
    useChatStore.setState(useChatStore.getInitialState());
    useChatStore.getState().addActiveTurn("bot", "turn-1");
    useOrdinaryQueuedDeliveries.setState({ messages: {} });
    useSendNowClicks.setState({ clicks: {} });
    resetInterBotDeliveryTracking();
    handleInterBotDelivery(event("QUEUED"));
  };
  const answer = (t: test.TestContext, response: () => Response) => t.mock.method(globalThis, "fetch", async () => response());
  const send = () => sendQueuedDeliveryNow("m1", "bot", "d1");

  test(`${who}: sent only once the running reply took it`, async (t) => {
    queue();
    answer(t, () => Response.json({ ok: true }));
    await send();
    assert.equal(click().state, "sending", "an accepted request is not a delivery");
    handleInterBotDelivery(event("QUEUED", { delivery_mode: "steer", revision: 2 }));
    handleInterBotDelivery(event("STEERING", { delivery_mode: "steer", revision: 3 }));
    assert.equal(click().state, "sending");
    handleInterBotDelivery(event("DELIVERED", { delivery_mode: "steer", revision: 4 }));
    assert.equal(click().state, "sent");
    assert.equal(useOrdinaryQueuedDeliveries.getState().messages.m1, undefined);
  });

  test(`${who}: a run that refuses it leaves it queued and says so`, async (t) => {
    queue();
    answer(t, () => Response.json({ ok: true }));
    await send();
    handleInterBotDelivery(event("STEERING", { delivery_mode: "steer" }));
    handleInterBotDelivery(event("QUEUED", { delivery_mode: "steer_rejected" }));
    assert.equal(click().state, "refused");
    assert.equal(click().text, STILL_QUEUED);
    assert.equal(useOrdinaryQueuedDeliveries.getState().messages.m1.state, "queued");
    handleInterBotDelivery(event("DISPATCHING"));
    assert.equal(click(), undefined, "its own turn started: nothing left to say");
  });

  test(`${who}: a refused request says why in place`, async (t) => {
    queue();
    answer(t, () => Response.json({ detail: "steer_images_unsupported" }, { status: 409 }));
    await send();
    assert.match(click().text!, /can't take images.*still queued/);
  });

  test(`${who}: nothing is claimed when the bridge can't say whether it arrived`, async (t) => {
    queue();
    answer(t, () => Response.json({ ok: true }));
    await send();
    handleInterBotDelivery(event("STEERING", { delivery_mode: "steer" }));
    handleInterBotDelivery(event("DELIVERED", { delivery_mode: "steer", steer_uncertain: { generation: 0, reason: "teardown" } }));
    assert.equal(click(), undefined);
  });
}

test("cancelling a bot's message isn't undone by a repeated queued event", () => {
  useOrdinaryQueuedDeliveries.setState({ messages: {} });
  const { held: hold, cancelling } = useOrdinaryQueuedDeliveries.getState();
  hold("m2", "bot", "d2", false, { kind: "turn_running", gate: null });
  cancelling("m2", "d2");
  hold("m2", "bot", "d2", false, { kind: "system_hold", gate: "freeze" });
  assert.equal(useOrdinaryQueuedDeliveries.getState().messages.m2.state, "cancelling");
});
