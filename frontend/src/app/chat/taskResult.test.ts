import assert from "node:assert/strict";
import test from "node:test";

import { extractTaskInfo } from "./taskResult";

const task = {
  id: "cms612v6y00020np",
  shortId: "TASK-649",
  title: "Open created tasks from tool cards",
  status: "QUEUED",
};

test("extractTaskInfo parses a direct task result", () => {
  assert.deepEqual(extractTaskInfo(task), task);
});

test("extractTaskInfo parses a nested tasks_update result", () => {
  assert.deepEqual(extractTaskInfo({ ok: true, task }), task);
});

test("extractTaskInfo unwraps a typed MCP text block", () => {
  assert.deepEqual(
    extractTaskInfo([{ type: "text", text: JSON.stringify(task) }]),
    task,
  );
});

test("extractTaskInfo unwraps the untyped MCP text block used by tool activity", () => {
  assert.deepEqual(
    extractTaskInfo([{ text: JSON.stringify(task) }]),
    task,
  );
});

test("extractTaskInfo checks later content blocks after a server error", () => {
  assert.deepEqual(
    extractTaskInfo([
      { text: JSON.stringify({ error: "Server error" }) },
      { text: JSON.stringify(task) },
    ]),
    task,
  );
});

test("extractTaskInfo recovers identifying fields from a truncated history preview", () => {
  const fullResult = JSON.stringify([{
    text: JSON.stringify({
      id: task.id,
      shortId: task.shortId,
      title: task.title,
      description: "x".repeat(3_000),
      status: task.status,
    }),
    type: "text",
  }]);
  const truncatedResult = fullResult.slice(0, 2_000);

  assert.deepEqual(extractTaskInfo(truncatedResult), {
    id: task.id,
    shortId: task.shortId,
    title: task.title,
    status: undefined,
  });
});

test("extractTaskInfo does not treat unrelated truncated JSON as a task", () => {
  assert.equal(extractTaskInfo('[{"text":"{\\"error\\":\\"Server error'), null);
});
