import assert from "node:assert/strict";
import test from "node:test";
import { continuityStatusLabel, fetchSessionDetails, isSessionResetReceipt, sessionDetailsUrl, sessionRecordPresentation } from "./sessionDetailsApi";

test("details URL carries explicit ownership and stable session or message identity", () => {
  const session = new URL(sessionDetailsUrl({ sessionId: "s/1", botId: "caid", userId: "operator", offset: 50 }), "http://test");
  assert.equal(session.pathname, "/api/chat/sessions/s%2F1/details");
  assert.equal(session.searchParams.get("user"), "operator");
  assert.equal(session.searchParams.get("bot_id"), "caid");
  assert.equal(session.searchParams.get("offset"), "50");
  assert.match(sessionDetailsUrl({ messageId: "m/1", botId: "caid", userId: null }), /by-message\/m%2F1\/details/);
});

test("reset receipt affordance doesn't match mentions or synthetic continuity acknowledgements", () => {
  assert.ok(isSessionResetReceipt("Session reset. Seeded 58 recent messages. Continuity restored."));
  assert.ok(isSessionResetReceipt("Session reset. Ready for a new conversation."));
  assert.ok(isSessionResetReceipt("New conversation started. Loaded skills: a."));
  assert.ok(!isSessionResetReceipt("We should change the Session reset. message."));
  assert.ok(!isSessionResetReceipt("Context restored — I've reviewed our prior summaries."));
});

test("selected context is never labelled restored without a receipt", () => {
  assert.match(continuityStatusLabel("prepared"), /unconfirmed/);
  assert.equal(continuityStatusLabel("restored"), "Context restored");
  assert.match(continuityStatusLabel("failed"), /failed/);
  assert.match(continuityStatusLabel("empty"), /No earlier messages/);
});

test("legacy metadata cannot turn the read-only viewer into an error boundary", () => {
  assert.deepEqual(sessionRecordPresentation({ title: { bad: true }, reset_predecessor_ids: "bad", reset_successor_id: {}, agent_session_key_models: ["bad"] }), {
    title: "Conversation session", model: undefined, predecessors: [], successor: null, resetAt: null,
  });
  assert.equal(sessionRecordPresentation({ agent_session_key_models: { bad: {}, good: "recorded-model" } }).model, "recorded-model");
  assert.equal(sessionRecordPresentation({}, "capture-model").model, "capture-model");
});

test("a loaded session uses the shared label rule, date fallback included (TASK-2061)", () => {
  const started = "2026-03-04T12:00:00Z";
  assert.match(sessionRecordPresentation({ title: "cut copy", title_source: "auto" }, undefined,
    { first_message_text: null, started_at: started }).title, /^Conversation from /);
  assert.equal(sessionRecordPresentation({ title: "cut copy", title_source: "auto" }, undefined,
    { first_message_text: "Message from bot 'gavel': full line\nmore", initiated_by: { kind: "bot", id: "gavel" }, started_at: started }).title,
  "full line");
  assert.equal(sessionRecordPresentation({ title: "Mine", title_source: "user" }, undefined, { started_at: started }).title, "Mine");
});

test("details fetch handles missing and deleted records without exposing server internals", async (context) => {
  let status = 404;
  context.mock.method(globalThis, "fetch", async () => new Response("internal error details", { status }));
  await assert.rejects(fetchSessionDetails("/test"), /no longer available/);
  status = 410;
  await assert.rejects(fetchSessionDetails("/test"), /no longer available/);
});
