import assert from "node:assert/strict";
import test from "node:test";
import { normalizeThread, type ThreadMeta } from "./useThreadStore";
import {
  formatModelName,
  formatThreadDuration,
  groupThreads,
  listedThreads,
  matchesThread,
  threadPreview,
} from "./threadPresentation";

function thread(overrides: Partial<ThreadMeta> = {}): ThreadMeta {
  return {
    id: "thread-1",
    botId: "snark",
    title: "Conversation picker redesign",
    titleSource: "auto",
    firstMessageText: "please redesign this",
    initiatedBy: { kind: "user", id: "operator" },
    status: "archived",
    startedAt: "2026-08-04T12:00:00Z",
    endedAt: "2026-08-04T13:05:00Z",
    archivedAt: "2026-08-04T13:05:00Z",
    firstMessageAt: "2026-08-04T12:02:00Z",
    lastActivityAt: "2026-08-04T13:02:00Z",
    messageCount: 12,
    turnCount: 6,
    firstUserMessage: "please redesign this",
    lastUserMessage: "make the metadata useful",
    summary: "[HISTORICAL SUMMARY] Summary: Rebuilt the conversation picker.",
    model: "openai_chatgpt/gpt-5.6-sol",
    forkedFrom: null,
    ...overrides,
  };
}

test("session API normalization preserves enriched picker metadata", () => {
  const normalized = normalizeThread({
    id: "api-thread",
    bot_id: "snark",
    status: "archived",
    started_at: "2026-08-04T12:00:00Z",
    ended_at: "2026-08-04T13:00:00Z",
    archived_at: "2026-08-04T13:00:00Z",
    first_message_at: "2026-08-04T12:01:00Z",
    last_activity_at: "2026-08-04T12:58:00Z",
    message_count: 9,
    turn_count: 5,
    first_user_message: "start",
    last_user_message: "finish",
    summary: "the useful summary",
    session_metadata: {
      title: "API thread",
      title_source: "auto",
      agent_session_key_models: { claude_code: "openai_chatgpt/gpt-5.6-sol" },
    },
  });

  assert.equal(normalized.lastActivityAt, "2026-08-04T12:58:00Z");
  assert.equal(normalized.messageCount, 9);
  assert.equal(normalized.turnCount, 5);
  assert.equal(normalized.summary, "the useful summary");
  assert.equal(normalized.model, "openai_chatgpt/gpt-5.6-sol");
});

test("a card session carries its card; other sessions carry none (TASK-3323)", () => {
  const base = { id: "s", bot_id: "b", status: "archived", started_at: "2026-08-04T12:00:00Z", ended_at: null, archived_at: null };
  assert.equal(normalizeThread({ ...base, session_metadata: { origin: "task", task_ref: "task-12", title: "TASK-12", title_source: "task" } }).taskRef, "TASK-12");
  assert.equal(normalizeThread({ ...base, session_metadata: { task_ref: "TASK-12" } }).taskRef, null);
  assert.equal(normalizeThread({ ...base, session_metadata: null }).taskRef, null);
});

test("normalization labels from the full first message, not a stored auto copy", () => {
  const full = `${"Investigate the flaky gate ".repeat(12)}needle-after-the-cut\nsecond line`;
  const base = {
    id: "t", bot_id: "snark", status: "archived", started_at: "2026-08-04T12:00:00Z",
    ended_at: null, archived_at: null, first_message_text: full,
    initiated_by: { kind: "bot", id: "gavel" },
  };
  const auto = normalizeThread({ ...base, session_metadata: { title: full.slice(0, 60), title_source: "auto" } });
  assert.ok(auto.title.endsWith("needle-after-the-cut"));
  assert.equal(auto.firstMessageText, full);
  assert.deepEqual(auto.initiatedBy, { kind: "bot", id: "gavel" });
  assert.equal(matchesThread(auto, "needle-after"), true);
  const renamed = normalizeThread({ ...base, session_metadata: { title: "My name", title_source: "user" } });
  assert.equal(renamed.title, "My name");
  const empty = normalizeThread({ ...base, first_message_text: null, initiated_by: null });
  assert.match(empty.title, /^Conversation from /);
});

test("thread preview prefers and cleans a stored summary", () => {
  assert.equal(threadPreview(thread()), "Rebuilt the conversation picker.");
});

test("search covers summary, preview, model, and title metadata", () => {
  const value = thread();
  assert.equal(matchesThread(value, "rebuilt"), true);
  assert.equal(matchesThread(value, "gpt-5.6"), true);
  assert.equal(matchesThread(value, "useful"), true);
  assert.equal(matchesThread(value, "weather"), false);
});

test("duration uses actual first and last message activity", () => {
  assert.equal(formatThreadDuration(thread()), "1h");
});

test("model display drops provider namespace", () => {
  assert.equal(formatModelName("openai_chatgpt/gpt-5.6-sol"), "gpt-5.6-sol");
});

test("groups keep the active thread separate and bucket past activity", () => {
  const now = new Date("2026-08-05T15:00:00Z");
  const groups = groupThreads([
    thread({ id: "current", status: "active", lastActivityAt: "2026-08-05T14:00:00Z" }),
    thread({ id: "today", lastActivityAt: "2026-08-05T12:00:00Z" }),
    thread({ id: "yesterday", lastActivityAt: "2026-08-04T12:00:00Z" }),
    thread({ id: "week", lastActivityAt: "2026-08-01T12:00:00Z" }),
    thread({ id: "older", lastActivityAt: "2026-07-01T12:00:00Z" }),
  ], now);

  assert.deepEqual(groups.map((group) => group.label), [
    "Current",
    "Today",
    "Yesterday",
    "Previous 7 days",
    "Older",
  ]);
});

test("a private conversation is listed only while it's open", () => {
  const saved = thread({ id: "a" });
  const hidden = thread({ id: "b", private: true });
  const open = thread({ id: "c", private: true });
  assert.deepEqual(listedThreads([saved, hidden, open], "c").map((t) => t.id), ["a", "c"]);
  assert.deepEqual(listedThreads([saved, hidden, open], null).map((t) => t.id), ["a"]);
});
