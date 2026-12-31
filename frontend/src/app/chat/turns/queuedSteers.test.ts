import assert from "node:assert/strict";
import test from "node:test";
import { TURN_ENDED_UNSETTLED, useQueuedSteers } from "./queuedSteers";

const id = "12345678-1234-4234-8234-123456789abc";
const event = (state: string, messageId = id, botId = "caid") => ({
  message_id: messageId, bot_id: botId, user_id: "operator", state,
});

test("queued → started → completed; a late queued event cannot reopen escalation", () => {
  const store = useQueuedSteers.getState();
  store.begin(id, { botId: "caid", userId: "operator", turnId: "turn-a" });
  store.lifecycle(event("queued"));
  store.accepted(id, true);
  assert.equal(useQueuedSteers.getState().messages[id].state, "queued");
  store.lifecycle(event("started"));
  store.lifecycle(event("queued"));
  assert.equal(useQueuedSteers.getState().messages[id].state, "started");
  store.lifecycle(event("completed"));
  assert.equal(useQueuedSteers.getState().messages[id].state, "completed");
  store.remove(id);
});

test("a stop-swept steer drops its status: it runs as the next turn (TASK-3406)", () => {
  const store = useQueuedSteers.getState();
  store.begin(id, { botId: "caid", userId: "operator", turnId: "turn-a" });
  store.accepted(id, true);
  store.lifecycle({ ...event("cancelled"), proof: "stop_sweep" });
  assert.equal(useQueuedSteers.getState().messages[id], undefined);
  store.begin(id, { botId: "caid", userId: "operator", turnId: "turn-a" });
  store.accepted(id, true);
  store.lifecycle({ ...event("cancelled"), proof: "sweep_receipt" });
  assert.equal(useQueuedSteers.getState().messages[id].state, "cancelled");
  store.remove(id);
});

test("wrong bot or message id cannot change another queued bubble", () => {
  const store = useQueuedSteers.getState();
  store.begin(id, { botId: "caid", userId: "operator", turnId: "turn-b" });
  store.lifecycle(event("started", id, "snark"));
  store.lifecycle(event("started", "different"));
  assert.equal(useQueuedSteers.getState().messages[id].state, "sending");
  store.accepted(id, false);
  assert.equal(useQueuedSteers.getState().messages[id].canEscalate, false);
  store.remove(id);
});

test("a refused interrupt stays queued, drops the button and keeps its reason (TASK-1300)", () => {
  const store = useQueuedSteers.getState();
  store.begin(id, { botId: "caid", userId: "operator", turnId: "turn-c" });
  store.accepted(id, true);
  store.interrupting(id);
  store.lifecycle(event("queued"));
  assert.equal(useQueuedSteers.getState().messages[id].state, "interrupting");
  store.interruptRefused(id, "Couldn't interrupt: the turn already ended.");
  const entry = useQueuedSteers.getState().messages[id];
  assert.equal(entry.state, "queued");
  assert.equal(entry.canEscalate, false);
  assert.equal(entry.refusal, "Couldn't interrupt: the turn already ended.");
  store.remove(id);
});

test("a refusal that lands after the lifecycle settled the steer changes nothing", () => {
  const store = useQueuedSteers.getState();
  store.begin(id, { botId: "caid", userId: "operator", turnId: "turn-c2" });
  store.accepted(id, true);
  store.interrupting(id);
  store.lifecycle(event("cancelled"));
  store.interruptRefused(id, "late");
  assert.equal(useQueuedSteers.getState().messages[id].state, "cancelled");
  assert.equal(useQueuedSteers.getState().messages[id].refusal, undefined);
  store.remove(id);
});

test("an uncertain lifecycle frame shows as uncertain but never undoes completed", () => {
  const store = useQueuedSteers.getState();
  store.begin(id, { botId: "caid", userId: "operator", turnId: "turn-c3" });
  store.accepted(id, true);
  store.interruptRefused(id, "ignored: not interrupting");
  assert.equal(useQueuedSteers.getState().messages[id].refusal, undefined);
  store.lifecycle(event("uncertain"));
  assert.equal(useQueuedSteers.getState().messages[id].state, "uncertain");
  store.lifecycle(event("completed"));
  store.lifecycle(event("uncertain"));
  assert.equal(useQueuedSteers.getState().messages[id].state, "completed");
  store.remove(id);
});

test("cancel holds its button disabled until a receipt and ignores late queued/started events", () => {
  const store = useQueuedSteers.getState();
  store.begin(id, { botId: "caid", userId: "operator", turnId: "turn-d" });
  assert.equal(useQueuedSteers.getState().messages[id].canCancel, false);
  store.accepted(id, true, true);
  assert.equal(useQueuedSteers.getState().messages[id].canCancel, true);
  store.cancelling(id);
  store.lifecycle(event("queued"));
  assert.equal(useQueuedSteers.getState().messages[id].state, "cancelling");
  store.lifecycle(event("cancelled"));
  store.lifecycle(event("started"));
  assert.equal(useQueuedSteers.getState().messages[id].state, "cancelled");
  store.remove(id);
});

test("a confirmed started event wins over a failed cancellation attempt", () => {
  const store = useQueuedSteers.getState();
  store.begin(id, { botId: "caid", userId: "operator", turnId: "turn-e" });
  store.accepted(id, true);
  store.cancelling(id);
  store.lifecycle(event("started"));
  assert.equal(useQueuedSteers.getState().messages[id].state, "started");
  store.remove(id);
});

test("an ended turn settles its unconfirmed steers as uncertain (TASK-1317)", () => {
  const store = useQueuedSteers.getState();
  const ids = { queued: "q-1317", now: "n-1317", sending: "s-1317", started: "r-1317", separate: "m-1317", other: "o-1317" };
  for (const messageId of Object.values(ids)) store.begin(messageId, { botId: "caid", userId: "operator", turnId: "turn-1317" });
  store.begin(ids.other, { botId: "caid", userId: "operator", turnId: "turn-other" });
  store.accepted(ids.queued, true);
  store.begin(ids.now, { botId: "caid", userId: "operator", turnId: "turn-1317", priority: "now" });
  store.accepted(ids.now, false);
  store.accepted(ids.started, false);
  store.lifecycle(event("started", ids.started));
  store.accepted(ids.separate, false, false, true);
  store.accepted(ids.other, false);

  useQueuedSteers.getState().turnEnded("caid", "turn-1317");
  useQueuedSteers.getState().turnEnded("snark", "turn-other");
  const state = (messageId: string) => useQueuedSteers.getState().messages[messageId];
  assert.equal(state(ids.queued).state, "uncertain");
  assert.equal(state(ids.queued).error, TURN_ENDED_UNSETTLED);
  assert.equal(state(ids.now).state, "uncertain");
  assert.equal(state(ids.sending).state, "sending", "the HTTP request still owns its outcome");
  assert.equal(state(ids.started).state, "started");
  assert.equal(state(ids.separate).state, "queued", "a maintenance-queued message is its own later turn");
  assert.equal(state(ids.other).state, "queued", "another bot's or turn's steer is untouched");

  // A real frame that arrives late still wins, and drops the stale explanation.
  store.lifecycle(event("started", ids.queued));
  assert.equal(state(ids.queued).state, "started");
  assert.equal(state(ids.queued).error, undefined);
  for (const messageId of Object.values(ids)) store.remove(messageId);
});

test("a late cancelled frame replaces the turn-end explanation (TASK-1317)", () => {
  const store = useQueuedSteers.getState();
  store.begin(id, { botId: "caid", userId: "operator", turnId: "turn-1317c" });
  store.accepted(id, false, true);
  store.turnEnded("caid", "turn-1317c");
  assert.equal(useQueuedSteers.getState().messages[id].error, TURN_ENDED_UNSETTLED);
  store.lifecycle(event("cancelled"));
  assert.equal(useQueuedSteers.getState().messages[id].state, "cancelled");
  assert.equal(useQueuedSteers.getState().messages[id].error, undefined);
  store.remove(id);
});

for (const state of ["started", "completed", "cancelled"]) {
  test(`late HTTP failure cannot downgrade a ${state} receipt`, () => {
    const store = useQueuedSteers.getState();
    store.begin(id, { botId: "fixture-agent", userId: "operator", turnId: "receipt-turn" });
    store.lifecycle(event(state, id, "fixture-agent"));
    store.fail(id, "late timeout");
    assert.equal(useQueuedSteers.getState().messages[id].state, state);
    assert.equal(useQueuedSteers.getState().messages[id].error, undefined);
    store.remove(id);
  });
}

test("a spoken message gets the typed row and controls from its queued event (TASK-3806)", () => {
  const store = useQueuedSteers.getState();
  const spoken = { ...event("queued"), turn_id: "turn-call", origin: "bot", user_authored: true, can_escalate: true, can_cancel: true };
  store.lifecycle(spoken);
  assert.deepEqual(useQueuedSteers.getState().messages[id], {
    botId: "caid", userId: "operator", turnId: "turn-call", state: "queued", canEscalate: true, canCancel: true, spoken: true,
  });
  store.interrupting(id);
  store.lifecycle({ ...event("started"), origin: "bot" });
  store.lifecycle(spoken);
  assert.equal(useQueuedSteers.getState().messages[id].state, "started");
  store.remove(id);
});

test("another bot's queued message never gets a row, and a withdrawn spoken one drops it", () => {
  const store = useQueuedSteers.getState();
  store.lifecycle({ ...event("queued"), turn_id: "turn-call", origin: "bot" });
  assert.equal(useQueuedSteers.getState().messages[id], undefined);
  store.lifecycle({ ...event("queued"), turn_id: "turn-call", origin: "bot", user_authored: true, can_escalate: true, can_cancel: true });
  store.lifecycle({ ...event("cancelled"), origin: "bot", proof: "user_cancel" });
  assert.equal(useQueuedSteers.getState().messages[id], undefined);
  const again = { ...event("queued"), origin: "bot", user_authored: true, can_escalate: true, can_cancel: true };
  store.lifecycle({ ...again, turn_id: "turn-call" });
  assert.equal(useQueuedSteers.getState().messages[id], undefined, "a repeated queued event must not revive it");
  store.lifecycle({ ...again, turn_id: "turn-next" });
  assert.equal(useQueuedSteers.getState().messages[id].turnId, "turn-next");
  store.remove(id);
});
