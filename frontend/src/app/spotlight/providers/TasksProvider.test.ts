import assert from "node:assert/strict";
import test from "node:test";

import { tasksSort, toTaskSearchResult } from "./TasksProvider";
import type { AgentTask } from "@/app/tasks/api";

function task(patch: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "c1",
    shortId: "TASK-1518",
    title: "Readable title",
    status: "IN_PROGRESS",
    description: "Longer technical description",
    outcome: null,
    updatedAt: "2026-10-26T12:00:00.000Z",
    project: null,
    ...patch,
  } as AgentTask;
}

test("task identity and status travel as structured data, not snippet prose", () => {
  const r = toTaskSearchResult(task({ outcome: "What the user gets" }));
  assert.deepEqual(r.task, { shortId: "TASK-1518", status: "IN_PROGRESS", id: "c1", focusRank: null });
  assert.equal(r.title, "Readable title");
  assert.equal(r.subtitle, "What the user gets");
  assert.doesNotMatch(r.subtitle ?? "", /TASK-1518|In progress/);
});

test("subtitle falls back to the description and is omitted when empty", () => {
  assert.equal(toTaskSearchResult(task()).subtitle, "Longer technical description");
  assert.equal(toTaskSearchResult(task({ description: "", outcome: null })).subtitle, undefined);
});

test("badge is the project only; status never doubles as the badge", () => {
  assert.equal(toTaskSearchResult(task()).badge, undefined);
  const r = toTaskSearchResult(task({ project: { id: "p", name: "Core", color: "#38bdf8" } as AgentTask["project"] }));
  assert.equal(r.badge, "Core");
  assert.equal(r.badgeColor, "#38bdf8");
});

test("copy reference and deep link are unchanged", () => {
  const r = toTaskSearchResult(task());
  assert.equal(r.href, "/tasks/projects?task=TASK-1518");
  assert.match(r.copyRef ?? "", /^TASK-1518 "Readable title" — tasks_get\("TASK-1518"\)$/);
  assert.equal(typeof r.onSelect, "function");
});

test("Best matches asks the route to rank; other orders load the newest matches (TASK-1592)", () => {
  assert.equal(tasksSort(undefined), "relevance");
  assert.equal(tasksSort("relevance"), "relevance");
  for (const order of ["recent", "oldest", "title"]) assert.equal(tasksSort(order), "updated");
});

test("a result carries its card's labels", () => {
  assert.deepEqual(toTaskSearchResult(task({ labels: ["phone"] })).task?.labels, ["phone"]);
  assert.equal(toTaskSearchResult(task({ labels: [] })).task?.labels, undefined);
});
