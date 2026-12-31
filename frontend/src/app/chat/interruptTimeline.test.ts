import assert from "node:assert/strict";
import test from "node:test";
import { projectInterruptTimeline } from "./interruptTimeline";
import type { Message } from "./useChatStore";

const message = (patch: Partial<Message> & Pick<Message, "id" | "role">): Message => ({
  content: "",
  ...patch,
});

test("projects an anchored interrupt into its source turn", () => {
  const source = message({ id: "user-1", role: "user", content: "start" });
  const interrupt = message({
    id: "user-2",
    role: "user",
    content: "change direction",
    interruptSourceMessageId: "user-1",
    interruptContentOffset: 42,
  });

  const projected = projectInterruptTimeline([source, interrupt]);

  assert.deepEqual(projected.visibleMessages, [source]);
  assert.deepEqual(projected.interruptsBySourceMessageId["user-1"], [
    { message: interrupt, offset: 42 },
  ]);
  assert.deepEqual(projected.hostMessageIdByInterruptId, { "user-2": "user-1" });
});

test("an interrupt that ran as its own turn after Stop stays top-level (TASK-3406)", () => {
  const source = message({ id: "user-1", role: "user", content: "start" });
  const interrupt = message({
    id: "user-2", role: "user", content: "queued then Stop",
    interruptSourceMessageId: "user-1", interruptContentOffset: 0,
  });
  const reply = message({ id: "asst-2", role: "assistant", content: "ok", replyToMessageId: "user-2" });

  const projected = projectInterruptTimeline([source, interrupt, reply]);

  assert.deepEqual(projected.visibleMessages, [source, interrupt, reply]);
  assert.equal(projected.interruptsBySourceMessageId["user-1"], undefined);
});

test("hosts a settled interrupt in the source turn's assistant row", () => {
  const source = message({ id: "user-1", role: "user", content: "start" });
  const assistant = message({
    id: "assistant-1",
    role: "assistant",
    content: "working",
    replyToMessageId: "user-1",
  });
  const interrupt = message({
    id: "user-2",
    role: "user",
    content: "change direction",
    interruptSourceMessageId: "user-1",
    interruptContentOffset: 7,
  });

  const projected = projectInterruptTimeline([source, interrupt, assistant]);

  assert.deepEqual(projected.visibleMessages, [source, assistant]);
  assert.deepEqual(projected.hostMessageIdByInterruptId, { "user-2": "assistant-1" });
});

test("a loaded reply hosts its interrupts while its source is on an older page (TASK-4863)", () => {
  const interrupt = message({
    id: "user-2", role: "user", content: "change direction",
    interruptSourceMessageId: "user-1", interruptContentOffset: 7,
  });
  const assistant = message({ id: "assistant-1", role: "assistant", content: "working", replyToMessageId: "user-1" });

  const projected = projectInterruptTimeline([interrupt, assistant]);

  assert.deepEqual(projected.visibleMessages, [assistant]);
  assert.deepEqual(projected.interruptsBySourceMessageId["user-1"], [{ message: interrupt, offset: 7 }]);
  assert.deepEqual(projected.hostMessageIdByInterruptId, { "user-2": "assistant-1" });
});

test("keeps an interrupt visible when its source is outside the loaded window", () => {
  const interrupt = message({
    id: "user-2",
    role: "user",
    content: "change direction",
    interruptSourceMessageId: "user-1",
    interruptContentOffset: 42,
  });

  const projected = projectInterruptTimeline([interrupt]);

  assert.deepEqual(projected.visibleMessages, [interrupt]);
  assert.deepEqual(projected.interruptsBySourceMessageId, {});
  assert.deepEqual(projected.hostMessageIdByInterruptId, {});
});

test("orders repeated interrupts by content offset then timestamp", () => {
  const source = message({ id: "user-1", role: "user" });
  const later = message({
    id: "user-3",
    role: "user",
    timestamp: "2026-08-03T12:00:03Z",
    interruptSourceMessageId: "user-1",
    interruptContentOffset: 80,
  });
  const sameOffsetFirst = message({
    id: "user-2",
    role: "user",
    timestamp: "2026-08-03T12:00:01Z",
    interruptSourceMessageId: "user-1",
    interruptContentOffset: 80,
  });
  const earliest = message({
    id: "user-0",
    role: "user",
    timestamp: "2026-08-03T12:00:02Z",
    interruptSourceMessageId: "user-1",
    interruptContentOffset: 10,
  });

  const projected = projectInterruptTimeline([source, later, sameOffsetFirst, earliest]);

  assert.deepEqual(
    projected.interruptsBySourceMessageId["user-1"].map((item) => item.message.id),
    ["user-0", "user-2", "user-3"],
  );
});
