import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ScheduledMessageBadge } from "../ScheduledMessageBadge";
import { useChatStore, type Message } from "../useChatStore";
import { deduplicateMessages } from "./messageMerge";
import { normalizeHistoryPayload } from "./normalize";
import { normalizeSchedulerOrigin } from "./schedulerOrigin";

const scheduler = { schedule_id: "schedule-1", occurrence_id: "run-1", scheduled_for: "2026-08-02T16:00:00+00:00" };
const row = { id: "persisted-user", role: "user", content: "Daily check", timestamp: 1000, scheduler };

test("history and session payloads preserve the dedicated trusted origin envelope", () => {
  for (const payload of [[row], { messages: [row] }, { session_id: "thread", messages: [row] }]) {
    assert.deepEqual(normalizeHistoryPayload(payload).messages[0].scheduler, scheduler);
  }
});

test("prompt text, metadata and delivery lookalikes cannot manufacture a badge", () => {
  const payload = [{ ...row, scheduler: undefined, content: JSON.stringify({ scheduler }), meta: { scheduler }, metadata: { scheduler }, message_kind: "scheduled_prompt" }];
  const message = normalizeHistoryPayload(payload).messages[0];
  assert.equal(message.scheduler, null);
  assert.equal(renderToStaticMarkup(<ScheduledMessageBadge message={message} />), "");
});

test("malformed origins are rejected, including non-zoned dates", () => {
  for (const raw of [null, [], "scheduler", {}, { ...scheduler, schedule_id: " " }, { ...scheduler, occurrence_id: 7 }, { ...scheduler, scheduled_for: "tomorrow" }, { ...scheduler, scheduled_for: "2026-08-02" }]) {
    assert.equal(normalizeSchedulerOrigin(raw), null);
  }
});

test("badge renders for user origins only with accessible scheduled time and ids", () => {
  const message = normalizeHistoryPayload([row]).messages[0];
  const markup = renderToStaticMarkup(<ScheduledMessageBadge message={message} />);
  assert.match(markup, />Scheduled</);
  assert.match(markup, /aria-label="Scheduled for/);
  assert.match(markup, /Schedule schedule-1/);
  assert.match(markup, /Run run-1/);
  for (const role of ["assistant", "system"] as const) {
    assert.equal(renderToStaticMarkup(<ScheduledMessageBadge message={{ ...message, role }} />), "");
    assert.equal(normalizeHistoryPayload([{ ...row, role }]).messages[0].scheduler, null);
  }
});

test("same-id history enriches an already visible SSE message and survives later merging", () => {
  const bare: Message = { id: row.id, role: "user", content: row.content, timestamp: 1000 };
  const hydrated = normalizeHistoryPayload([row]).messages[0];
  const [enriched] = deduplicateMessages([bare, hydrated]);
  assert.deepEqual(enriched.scheduler, scheduler);
  assert.deepEqual(deduplicateMessages([enriched, bare])[0].scheduler, scheduler);
  const cleared = normalizeHistoryPayload([{ ...row, scheduler: null }]).messages[0];
  assert.equal(deduplicateMessages([enriched, cleared])[0].scheduler, null);
});

test("text-fingerprint dedupe never spreads origin onto an unrelated server identity", () => {
  const messages: Message[] = [
    { id: "local-1", role: "user", content: "Repeat", timestamp: 1000, scheduler },
    { id: "other-id", role: "user", content: "Repeat", timestamp: 1001 },
  ];
  assert.equal(deduplicateMessages(messages)[0].scheduler, undefined);
});

test("store history reload, upsert and explicit owner-scope clearing retain correct badges", () => {
  const store = useChatStore.getState();
  const bot = "scheduler-origin-test";
  const hydrated = normalizeHistoryPayload([row]).messages[0];
  store.clearMessages(bot);
  store.upsertMessage(bot, { id: row.id, role: "user", content: row.content });
  store.setMessages(bot, [...useChatStore.getState().getBotState(bot).messages, hydrated]);
  assert.deepEqual(useChatStore.getState().getBotState(bot).messages[0].scheduler, scheduler);
  store.upsertMessage(bot, { id: row.id, role: "user", content: row.content });
  assert.deepEqual(useChatStore.getState().getBotState(bot).messages[0].scheduler, scheduler);
  store.upsertMessage(bot, { ...hydrated, scheduler: null });
  assert.equal(useChatStore.getState().getBotState(bot).messages[0].scheduler, null);
  store.clearMessages(bot);
});
