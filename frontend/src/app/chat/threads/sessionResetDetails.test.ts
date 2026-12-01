import assert from "node:assert/strict";
import test from "node:test";
import { hasRecordedContinuity, sessionDetailsUrl, type ContinuityRecord, type SessionDetails } from "./sessionDetailsApi";

function details(status: ContinuityRecord["status"], sources: (string | null)[]): SessionDetails {
  return {
    session: { id: "session", bot_id: "snark", user_id: "operator", started_at: null, ended_at: null, archived_at: null, status: "active", session_metadata: {} },
    continuity: { version: 1, status, captured_at: 1, settings: {}, source_message_ids: sources, shortened_indices: [], summary_count: 0, message_count: sources.length, approx_tokens: 0, oldest_timestamp: null, newest_timestamp: null },
    messages: [], total_count: sources.length, offset: 0, has_more: false,
  };
}

test("empty, legacy and unresolved sessions have no continuity action", () => {
  assert.equal(hasRecordedContinuity(undefined), false);
  assert.equal(hasRecordedContinuity({ ...details("empty", []), continuity: null }), false);
  assert.equal(hasRecordedContinuity(details("empty", [])), false);
  assert.equal(hasRecordedContinuity(details("restored", [])), false);
  // An explicitly empty record wins over inconsistent leftover source IDs.
  assert.equal(hasRecordedContinuity(details("empty", ["stale-source"])), false);
});

test("recorded continuity remains discoverable even when source rows are gone", () => {
  assert.equal(hasRecordedContinuity(details("restored", ["source"])), true);
  assert.equal(hasRecordedContinuity(details("restored", [null])), true);
});

test("nonempty prepared and failed records retain their diagnostic viewer", () => {
  assert.equal(hasRecordedContinuity(details("prepared", ["source"])), true);
  assert.equal(hasRecordedContinuity(details("failed", ["source"])), true);
  assert.equal(hasRecordedContinuity(details("prepared", [])), false);
  assert.equal(hasRecordedContinuity(details("failed", [])), false);
});

test("availability uses a bounded source page without changing full viewer pagination", () => {
  const params = { messageId: "receipt/1", botId: "snark", userId: "operator" };
  const probe = new URL(sessionDetailsUrl({ ...params, limit: 1 }), "http://test");
  assert.equal(probe.searchParams.get("limit"), "1");
  assert.equal(probe.searchParams.get("bot_id"), "snark");
  assert.equal(probe.searchParams.get("user"), "operator");
  assert.equal(probe.pathname, "/api/chat/sessions/by-message/receipt%2F1/details");
  assert.equal(new URL(sessionDetailsUrl(params), "http://test").searchParams.get("limit"), "50");
});
