import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  __resetQueueHoldsForTests,
  cancelAllQueueHold,
  fetchQueueHold,
  liveQueueHold,
  parseQueueHold,
  resumeQueueHold,
  selectQueueHold,
  setQueueHold,
  useQueueHolds,
} from "./queueHold";
import { __resetStopRequestsForTests, requestTurnStop } from "./stopTurn";
import { QueueHoldStripView } from "../QueueHoldStrip";
import { useNotificationStore } from "../../notifications/useNotificationStore";

const EXPIRES = "2026-10-24T12:10:00+00:00";
const SUMMARY = { gate_id: 7, expires_at: EXPIRES, queued_count: 3 };
const HOLD = { gateId: 7, expiresAt: Date.parse(EXPIRES), queuedCount: 3 };
const noop = () => {};
const held = (bot: string) => selectQueueHold(bot)(useQueueHolds.getState());

test("an app summary parses; anything malformed reads as no hold", () => {
  assert.deepEqual(parseQueueHold(SUMMARY), HOLD);
  assert.deepEqual(parseQueueHold({ ...SUMMARY, queued_count: undefined }), { ...HOLD, queuedCount: 0 });
  assert.equal(parseQueueHold(null), null);
  assert.equal(parseQueueHold({ ...SUMMARY, expires_at: "soon" }), null);
  assert.equal(parseQueueHold({ ...SUMMARY, gate_id: "7" }), null);
});

test("a hold is shown only until it expires", () => {
  assert.equal(liveQueueHold(HOLD, HOLD.expiresAt - 1), HOLD);
  assert.equal(liveQueueHold(HOLD, HOLD.expiresAt), null);
  assert.equal(liveQueueHold(null, 0), null);
});

test("a user Stop seeds the bot's hold from the abort answer", async (t) => {
  __resetStopRequestsForTests();
  __resetQueueHoldsForTests();
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ok: true, detail: "aborted:cancelled", turn_id: "turn-1", queue_hold: SUMMARY }));
  await requestTurnStop({ turnId: "turn-1", botId: "bot-a", source: "chat_stop" });
  assert.deepEqual(held("bot-a"), HOLD);
  assert.equal(held("bot-b"), null);
});

test("an abort answer without the field leaves the hold alone; an explicit null clears it", async (t) => {
  __resetStopRequestsForTests();
  __resetQueueHoldsForTests();
  setQueueHold("bot-a", HOLD);
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, detail: "already_completed" }));
  await requestTurnStop({ turnId: "turn-2", botId: "bot-a", source: "chat_stop" });
  assert.deepEqual(held("bot-a"), HOLD);

  fetch.mock.mockImplementation(async () => Response.json({ ok: true, detail: "already_completed", queue_hold: null }));
  await requestTurnStop({ turnId: "turn-3", botId: "bot-a", source: "chat_stop" });
  assert.equal(held("bot-a"), null);
});

test("rehydrate reads GET queue-hold; a failed read keeps what we have", async (t) => {
  __resetQueueHoldsForTests();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ bot_id: "bot a", hold: { ...SUMMARY, queued: [] } }));
  await fetchQueueHold("bot a");
  assert.deepEqual(held("bot a"), HOLD);
  assert.equal(fetch.mock.calls[0].arguments[0], "/api/chat/proxy/v1/bots/bot%20a/queue-hold");

  fetch.mock.mockImplementation(async () => Response.json({ detail: "down" }, { status: 503 }));
  await fetchQueueHold("bot a");
  assert.deepEqual(held("bot a"), HOLD);

  fetch.mock.mockImplementation(async () => Response.json({ bot_id: "bot a", hold: null }));
  await fetchQueueHold("bot a");
  assert.equal(held("bot a"), null);
});

test("Resume and Cancel all POST their action and clear the hold; 409 means it is already gone", async (t) => {
  for (const [run, action, status] of [
    [resumeQueueHold, "resume", 200], [cancelAllQueueHold, "cancel-all", 200], [cancelAllQueueHold, "cancel-all", 409],
  ] as const) {
    __resetQueueHoldsForTests();
    setQueueHold("bot-a", HOLD);
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}, { status }));
    assert.equal(await run("bot-a"), status === 200);
    const [url, init] = fetch.mock.calls[0].arguments as [string, RequestInit];
    assert.equal(url, `/api/chat/proxy/v1/bots/bot-a/queue-hold/${action}`);
    assert.equal(init.method, "POST");
    assert.equal(fetch.mock.callCount(), 1, "success needs no re-read");
    assert.equal(held("bot-a"), null);
    fetch.mock.restore();
  }
});

test("a failed action reports it and re-reads the hold", async (t) => {
  __resetQueueHoldsForTests();
  useNotificationStore.getState().clear();
  setQueueHold("bot-a", HOLD);
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
    url.endsWith("/resume") ? Response.json({ detail: "db down" }, { status: 500 }) : Response.json({ hold: SUMMARY }));
  assert.equal(await resumeQueueHold("bot-a"), false);
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(held("bot-a"), HOLD);
  const [notice] = useNotificationStore.getState().notifications;
  assert.equal(notice.title, "Could not resume the queue");
  assert.match(notice.message, /HTTP 500: db down/);
});

test("the strip renders the count with Resume and Cancel all, and nothing without a hold", () => {
  const view = (props: Partial<Parameters<typeof QueueHoldStripView>[0]>) => renderToStaticMarkup(createElement(
    QueueHoldStripView, { hold: HOLD, pending: null, confirming: false, onResume: noop, onCancelAll: noop, ...props }));
  const html = view({});
  assert.match(html, /3 bot messages held after Stop/);
  assert.match(html, /Send now/);
  assert.match(html, /Cancel all/);
  assert.match(view({ confirming: true }), /Cancel 3\?/);
  assert.match(view({ pending: "resume" }), /Sending…/);
  const empty = view({ hold: { ...HOLD, queuedCount: 0 } });
  assert.match(empty, /Bot messages paused after Stop/);
  assert.match(empty, /Resume/);
  assert.doesNotMatch(empty, /Cancel all/);
  assert.equal(view({ hold: null }), "");
});
