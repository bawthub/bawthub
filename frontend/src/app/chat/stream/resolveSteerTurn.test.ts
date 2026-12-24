import assert from "node:assert/strict";
import test from "node:test";

import {
  resolveSteerTurn,
  shouldSendOrdinaryCompletionAfterSteerFailure,
} from "./resolveSteerTurn";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("returns the single authoritative active turn id", async () => {
  let requestedUrl = "";
  const result = await resolveSteerTurn("al bot", "operator user", async (input) => {
    requestedUrl = String(input);
    return jsonResponse({
      turns: [{ id: "turn-live", status: "streaming", trigger_message_id: "user-trigger", session_id: "durable-a" }],
    });
  });

  assert.equal(
    requestedUrl,
    "/api/chat/turn-logs?bot_id=al+bot&user_id=operator+user&active_only=true&limit=10",
  );
  assert.deepEqual(result, {
    ok: true,
    turnId: "turn-live",
    triggerMessageId: "user-trigger",
    sessionId: "durable-a",
    steerCaps: null,
  });
});

test("carries the active run's own steer caps, dropping unknown names (TASK-1243)", async () => {
  const result = await resolveSteerTurn("al", "operator", async () =>
    jsonResponse({ turns: [{ id: "turn-live", steer_caps: ["next", "bogus", 7] }] }),
  );
  assert.ok(result.ok);
  assert.deepEqual([...(result.steerCaps ?? [])], ["next"]);
  const none = await resolveSteerTurn("al", "operator", async () =>
    jsonResponse({ turns: [{ id: "turn-live", steer_caps: [] }] }),
  );
  assert.ok(none.ok);
  assert.equal(none.steerCaps?.size, 0, "an empty list is reported caps, not absence");
});

test("returns null when the backend says the bot is idle", async () => {
  const result = await resolveSteerTurn("al", "operator", async () =>
    jsonResponse({ turns: [] }),
  );

  assert.deepEqual(result, { ok: true, turnId: null, triggerMessageId: null, sessionId: null, steerCaps: null });
});

test("fails closed when multiple active turns are ambiguous", async () => {
  const result = await resolveSteerTurn("al", "operator", async () =>
    jsonResponse({ turns: [{ id: "turn-new" }, { id: "turn-old" }] }),
  );

  assert.deepEqual(result, {
    ok: false,
    detail: "multiple active turns found; refusing to guess which run to steer",
  });
});

test("fails closed when turn-state lookup errors", async () => {
  const result = await resolveSteerTurn("al", "operator", async () =>
    jsonResponse({ detail: "down" }, 503),
  );

  assert.deepEqual(result, {
    ok: false,
    detail: "turn-state lookup failed: HTTP 503",
  });
});

test("uses ordinary completion only for definitive steer rejection or a system hold", () => {
  assert.equal(
    shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "no_active_run" }),
    true,
  );
  assert.equal(
    shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "run_finishing" }),
    true,
  );
  assert.equal(
    shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "Turn is no longer active" }),
    true,
  );
  assert.equal(
    shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "Turn is no longer active or ownership mismatch" }),
    false,
  );
  assert.equal(
    shouldSendOrdinaryCompletionAfterSteerFailure(502, { detail: "run_finishing" }),
    false,
  );
  assert.equal(
    shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "active_run_mismatch" }),
    false,
  );
  assert.equal(
    shouldSendOrdinaryCompletionAfterSteerFailure(502, { detail: "no_active_run" }),
    false,
  );
  assert.equal(
    shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "steer_unsupported_transport" }),
    true,
  );
  assert.equal(
    shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "steer_priority_unsupported" }),
    false,
  );
  assert.equal(shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "system_held: app restart" }), false);
  assert.equal(shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "system_held" }), false);
  assert.equal(shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "system_held (until 2026-10-30T23:20:00Z)" }), false);
  assert.equal(shouldSendOrdinaryCompletionAfterSteerFailure(503, { detail: "system_frozen: maintenance" }), false);
  assert.equal(shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "system_held not a gate" }), false);
  assert.equal(shouldSendOrdinaryCompletionAfterSteerFailure(409, { detail: "system_held_not_a_gate" }), false);
  assert.equal(shouldSendOrdinaryCompletionAfterSteerFailure(409, null), false);
});

test("idle preview JSON refuses safely with a readable not-sent explanation", async () => {
  const result = await resolveSteerTurn("sample", "operator", async () =>
    jsonResponse({ detail: "preview_unavailable" }, 503));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.detail, /preview is not running.*message was not sent/);
});

for (const [label, response] of [
  ["old idle preview HTML", () => new Response("<!doctype html><title>House empty</title>", { headers: { "content-type": "text/html" } })],
  ["login document", () => new Response("<!doctype html><title>Sign in</title>", { headers: { "content-type": "text/html" } })],
  ["malformed JSON", () => new Response("{", { headers: { "content-type": "application/json" } })],
  ["missing turns", () => jsonResponse({ detail: "preview_unavailable" })],
  ["null JSON", () => jsonResponse(null)],
] as const) {
  test(`${label} never means an idle bot`, async () => {
    const result = await resolveSteerTurn("sample", "operator", async () => response());
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.detail, /message was not sent/);
      assert.doesNotMatch(result.detail, /Unexpected token|<!doctype/);
    }
  });
}
