import assert from "node:assert/strict";
import test from "node:test";
import { readIssue, isActive, summarizeIssues, senderLabel, headline, type BotQueue } from "./queueView";

const q = (over: Partial<BotQueue> = {}): BotQueue => ({
  bot_id: "alpha", waiting: { count: 0, oldest_age_seconds: null, head: null }, in_flight: [], open_turn: false,
  recent_failures: { count: 0, latest: [] }, ...over,
});
const f = (status: string, last_error: string | null, id = Math.random().toString()) =>
  ({ id, status, sender: "system", at: "2026-01-01T00:00:00Z", last_error });

test("past failures never make a bot active", () => {
    assert.equal(isActive(q({ recent_failures: { count: 3, latest: [f("FAILED", "x")] } })), false);
    assert.equal(isActive(q({ open_turn: true })), true);
  });
test("routine skips and planned cancellations are not problems", () => {
    for (const e of ["not_needed:no_active_run", "not_needed:run_ended", "not_needed:unsupported_backend", "Occurrence cancellation requested"])
      assert.equal(readIssue(f("CANCELLED", e)).kind, "routine");
  });
test("unfinalized stream is unconfirmed, not lost", () => {
    const i = readIssue(f("FAILED", "accepted reset outcome is ambiguous: streamed durable turn did not finalize (status=streaming)"));
    assert.equal(i.kind, "unconfirmed");
    assert.match(i.explain, /doesn't mean it was lost/);
  });
test("unknown reasons stay unknown", () => {
    assert.match(readIssue(f("FAILED", "kaboom")).explain, /doesn't recognize/);
    assert.equal(readIssue(f("CANCELLED", "weird")).kind, "problem");
  });
test("summarize counts routine and keeps unlisted remainder", () => {
    const b = summarizeIssues(q({ recent_failures: { count: 5, latest: [f("CANCELLED", "not_needed:no_active_run"), f("FAILED", "No SDK messages for 300.0s")] } }));
    assert.equal(b.total, 5);
    assert.equal(b.routine, 1);
    assert.equal(b.shown.length, 1);
  });
test("labels and headline", () => {
    assert.equal(senderLabel("scheduler:abc123"), "a scheduled prompt");
    assert.equal(headline([q()]), "All bots are idle. Nothing is waiting.");
    assert.equal(headline([q({ open_turn: true }), q({ waiting: { count: 2, oldest_age_seconds: 1, head: null } })]), "1 bot is working, 2 messages waiting.");
  });

test("emitted control and steer skips are routine", () => {
  for (const e of ["not_needed:control_revoked", "not_needed:control_released", "not_needed:steer_unsupported_transport",
    "not_needed:steer_priority_unsupported", "not_needed:steer_images_unsupported", "not_needed:future_reason"])
    assert.equal(readIssue(f("CANCELLED", e)).kind, "routine", e);
});

test("unsent older rows keep a bot out of the all-routine list", () => {
  const five = Array.from({ length: 5 }, () => f("CANCELLED", "not_needed:no_active_run"));
  const b = summarizeIssues(q({ recent_failures: { count: 6, latest: five } }));
  assert.equal(b.unlisted, 1);
  assert.equal(b.allRoutine, false);
  assert.equal(summarizeIssues(q({ recent_failures: { count: 5, latest: five } })).allRoutine, true);
});
