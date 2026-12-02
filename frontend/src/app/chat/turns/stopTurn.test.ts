import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  STOP_REQUEST_TIMEOUT_MS,
  __resetStopRequestsForTests,
  parseStopDetail,
  reportStopOutcome,
  requestTurnStop,
  selectBotStopping,
  selectMessageStopping,
  selectTurnStopping,
  useStopRequests,
} from "./stopTurn";
import { MessageStopButtonView } from "./MessageStopButton";
import { messageAbort } from "./messageAbort";
import { useNotificationStore } from "../../notifications/useNotificationStore";

const noop = () => {};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

test("Stop stays pending for the whole request and a second click joins it", async (t) => {
  __resetStopRequestsForTests();
  const reply = deferred<Response>();
  const fetch = t.mock.method(globalThis, "fetch", async () => reply.promise);

  const first = requestTurnStop({ turnId: "turn-1", botId: "bot-a", source: "chat_stop" });
  const second = requestTurnStop({ turnId: "turn-1", botId: "bot-a", source: "bot_list_stop" });
  assert.equal(first, second);
  assert.equal(fetch.mock.callCount(), 1);
  const state = useStopRequests.getState();
  assert.equal(selectTurnStopping("turn-1")(state), true);
  assert.equal(selectBotStopping("bot-a")(state), true);
  assert.equal(selectBotStopping("bot-b")(state), false);

  reply.resolve(Response.json({ ok: true, detail: "aborted:cancelled", turn_id: "turn-1" }));
  assert.deepEqual(await first, { ok: true, confirmed: true, state: "cancelled" });
  assert.equal(selectTurnStopping("turn-1")(useStopRequests.getState()), false);
  assert.equal(selectBotStopping("bot-a")(useStopRequests.getState()), false);

  const [, init] = fetch.mock.calls[0].arguments as [string, RequestInit];
  assert.deepEqual(JSON.parse(String(init.body)), { turn_id: "turn-1", source: "chat_stop" });
  assert.ok(init.signal instanceof AbortSignal, "the request carries the client ceiling");
});

test("a Stop's press provenance rides the abort request for the turn audit", async (t) => {
  __resetStopRequestsForTests();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, detail: "aborted:cancelled" }));
  const provenance = { input: "pointer" as const, pointer_type: "touch", chat_open_ms: 2400, visible_ms: 900 };
  await requestTurnStop({ turnId: "turn-2", botId: "bot-a", source: "chat_stop", provenance });
  const [, init] = fetch.mock.calls[0].arguments as [string, RequestInit];
  assert.deepEqual(JSON.parse(String(init.body)), { turn_id: "turn-2", source: "chat_stop", provenance });
});

test("client ceiling outlasts the app's 30s abort bound", () => {
  // llm-bawt turn_abort: ABORT_TEARDOWN_BOUND_S (25) + _ABORT_RPC_MARGIN_SECONDS (5).
  assert.ok(STOP_REQUEST_TIMEOUT_MS > 30_000);
});

test("failures clear the pending state and report why", async (t) => {
  __resetStopRequestsForTests();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "bridge unavailable" }, { status: 503 }));
  assert.deepEqual(
    await requestTurnStop({ turnId: "turn-2", botId: "bot-a", source: "chat_stop" }),
    { ok: false, error: "HTTP 503: bridge unavailable" },
  );
  fetch.mock.mockImplementation(async () => { throw new DOMException("timed out", "TimeoutError"); });
  assert.deepEqual(
    await requestTurnStop({ turnId: "turn-2", botId: "bot-a", source: "chat_stop" }),
    { ok: false, error: `No answer within ${STOP_REQUEST_TIMEOUT_MS / 1000}s` },
  );
  fetch.mock.mockImplementation(async () => { throw new Error("Network offline"); });
  assert.deepEqual(
    await requestTurnStop({ turnId: "turn-2", botId: "bot-a", source: "chat_stop" }),
    { ok: false, error: "Network offline" },
  );
  assert.deepEqual(useStopRequests.getState().pendingByTurn, {});
  assert.equal(fetch.mock.callCount(), 3, "a settled Stop never blocks a retry");
});

test("an accepted Stop carries the app's bridge outcome", async (t) => {
  __resetStopRequestsForTests();
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ok: true, detail: "aborted:rpc_unconfirmed", turn_id: "turn-3" }));
  assert.deepEqual(
    await requestTurnStop({ turnId: "turn-3", botId: "bot-a", source: "chat_stop" }),
    { ok: true, confirmed: false, state: "rpc_unconfirmed" },
  );
  fetch.mock.mockImplementation(async () => new Response("not json", { status: 200 }));
  assert.deepEqual(
    await requestTurnStop({ turnId: "turn-3", botId: "bot-a", source: "chat_stop" }),
    { ok: true, confirmed: false, state: "unknown" },
    "an unreadable success body is never reported as confirmed",
  );
});

test("only execution-confirmed outcomes count as confirmed", () => {
  // llm-bawt turn_abort.CONFIRMED_STATES plus the already-terminal answer.
  for (const state of ["cancelled", "worker_finalized"]) {
    assert.deepEqual(parseStopDetail(`aborted:${state}`), { confirmed: true, state });
  }
  assert.deepEqual(parseStopDetail("already_completed"), { confirmed: true, state: "already_completed" });
  for (const state of [
    "not_found", "tombstoned", "error", "rpc_unconfirmed", "bridge_unreachable",
    "unbound", "missing_request_id", "worker_unfinalized", "reserved", "something_new",
  ]) {
    assert.deepEqual(parseStopDetail(`aborted:${state}`), { confirmed: false, state });
  }
  for (const junk of [undefined, null, 42, "", "cancelled", "aborted", { detail: "aborted:cancelled" }]) {
    assert.deepEqual(parseStopDetail(junk), { confirmed: false, state: "unknown" });
  }
});

test("Stop reports: confirmed is silent, unconfirmed is a quiet note, failure is an error", () => {
  const where = { botId: "bot-a", turnId: "turn-4" };
  const notes = () => useNotificationStore.getState().notifications;
  useNotificationStore.getState().clear();

  reportStopOutcome({ ok: true, confirmed: true, state: "cancelled" }, where);
  assert.equal(notes().length, 0);

  reportStopOutcome({ ok: true, confirmed: false, state: "bridge_unreachable" }, where);
  assert.equal(notes().length, 1);
  assert.equal(notes()[0].tone, "info");
  assert.equal(notes()[0].title, "Stopped (unconfirmed)");
  assert.match(notes()[0].message, /could not be reached/);
  assert.match(notes()[0].message, /may still finish in the background/);

  useNotificationStore.getState().clear();
  reportStopOutcome({ ok: true, confirmed: false, state: "reserved" }, where);
  assert.equal(notes()[0].tone, "info");
  assert.match(notes()[0].message, /stopped before it started/);

  useNotificationStore.getState().clear();
  reportStopOutcome({ ok: true, confirmed: false, state: "something_new" }, where);
  assert.match(notes()[0].message, /did not report how it ended/);

  useNotificationStore.getState().clear();
  assert.deepEqual(parseStopDetail("contended"), { confirmed: false, state: "contended" });
  reportStopOutcome({ ok: true, confirmed: false, state: "contended" }, where);
  assert.equal(notes()[0].title, "Not stopped yet");
  assert.match(notes()[0].message, /Press Stop again/);

  useNotificationStore.getState().clear();
  reportStopOutcome({ ok: false, error: "HTTP 503: bridge unavailable" }, where);
  assert.equal(notes()[0].tone, "error");
  assert.equal(notes()[0].title, "Could not stop turn");
  assert.match(notes()[0].message, /may still be running.*HTTP 503: bridge unavailable/);
  useNotificationStore.getState().clear();
});

test("per-message Stop renders the pending state", () => {
  const render = (stopping: boolean) => renderToStaticMarkup(
    createElement(MessageStopButtonView, { stopping, onAbort: noop, className: "x" }),
  );
  const idle = render(false);
  assert.match(idle, /aria-label="Stop this turn"/);
  assert.doesNotMatch(idle, /disabled=""/);
  const pending = render(true);
  assert.match(pending, /aria-label="Stopping this turn"/);
  assert.match(pending, /aria-busy="true"/);
  assert.match(pending, /disabled=""/);
  assert.match(pending, /animate-spin/);
});

test("a per-message Stop pends only for its own turn while another turn of the bot is stopping", async (t) => {
  __resetStopRequestsForTests();
  const reply = deferred<Response>();
  t.mock.method(globalThis, "fetch", async () => reply.promise);
  const pending = requestTurnStop({ turnId: "turn-a", botId: "bot-a", source: "chat_stop" });
  const state = useStopRequests.getState();

  assert.equal(selectMessageStopping("bot-a", "turn-a")(state), true);
  assert.equal(selectMessageStopping("bot-a", "turn-b")(state), false, "the second turn stays stoppable");
  assert.equal(selectMessageStopping("bot-a", null)(state), true, "an unknown turn follows the bot-wide Stop");
  assert.equal(selectMessageStopping("bot-b", null)(state), false);

  reply.resolve(Response.json({ ok: true, detail: "aborted:cancelled" }));
  await pending;
  assert.equal(selectMessageStopping("bot-a", "turn-a")(useStopRequests.getState()), false);
});

test("a user message's Stop targets its own pending turn, else the bot, else the local stream", () => {
  const calls: string[] = [];
  const handlers = {
    pendingTurns: new Map([["turn-a", "msg-1"], ["turn-b", "msg-2"]]),
    abortTurn: (turnId: string) => { calls.push(`turn:${turnId}`); },
    abortAgent: () => { calls.push("bot"); },
    cancelStream: () => { calls.push("stream"); },
  };

  const own = messageAbort({ ...handlers, messageId: "msg-2", isAgentBot: true });
  assert.equal(own.stopTurnId, "turn-b");
  own.onAbort();
  const unknown = messageAbort({ ...handlers, messageId: "msg-9", isAgentBot: true });
  assert.equal(unknown.stopTurnId, null);
  unknown.onAbort();
  const unsaved = messageAbort({ ...handlers, messageId: undefined, isAgentBot: true });
  assert.equal(unsaved.stopTurnId, null);
  const local = messageAbort({ ...handlers, messageId: "msg-1", isAgentBot: false });
  assert.equal(local.stopTurnId, null);
  local.onAbort();

  assert.deepEqual(calls, ["turn:turn-b", "bot", "stream"]);
});
