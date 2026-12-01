import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TaskDependencySummary } from "@/app/tasks/api";
import TaskDependenciesSection, { closePickerOnEscape, dependencyCandidates, type TaskDependenciesSectionProps } from "./TaskDependenciesSection";

const dep = (n: number, status: TaskDependencySummary["status"] = "QUEUED"): TaskDependencySummary => ({
  id: `task-${n}`, shortId: `TASK-${n}`, title: `Title ${n}`, status,
});

function render(props: Partial<TaskDependenciesSectionProps>) {
  const full: TaskDependenciesSectionProps = {
    taskId: "task-1", dependsOn: [], dependedOnBy: [], editable: true,
    onOpen: () => {}, onSave: async () => {}, ...props,
  };
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}><TaskDependenciesSection {...full} /></QueryClientProvider>,
  );
}

test("the picker never offers the task itself or a current dependency", () => {
  const results = [dep(1), dep(2), dep(3), dep(4)];
  assert.deepEqual(dependencyCandidates(results, "task-1", [dep(3)]).map((r) => r.shortId), ["TASK-2", "TASK-4"]);
});

test("shows both directions with tag, text status and title", () => {
  const html = render({ dependsOn: [dep(2, "COMPLETED")], dependedOnBy: [dep(3, "BLOCKED")] });
  assert.match(html, />Depends on</);
  assert.match(html, />Blocks</);
  assert.match(html, /TASK-2/);
  assert.match(html, />Completed</);
  assert.match(html, /Title 2/);
  assert.match(html, /TASK-3/);
  assert.match(html, />Blocked</);
  assert.match(html, /Title 3/);
});

test("only 'depends on' rows can be removed, and only when editable", () => {
  const html = render({ dependsOn: [dep(2)], dependedOnBy: [dep(3)] });
  assert.match(html, /aria-label="Remove dependency on TASK-2"/);
  assert.doesNotMatch(html, /Remove dependency on TASK-3/);
  const readOnly = render({ dependsOn: [dep(2)], dependedOnBy: [dep(3)], editable: false });
  assert.doesNotMatch(readOnly, /Remove dependency/);
  assert.doesNotMatch(readOnly, /Add<\/button>/);
});

test("an editable task without dependencies offers Add; a read-only one renders nothing", () => {
  const html = render({});
  assert.match(html, /No dependencies/);
  assert.match(html, /Add<\/button>/);
  assert.equal(render({ editable: false }), "");
});

test("Escape in the picker closes only the picker and stops before the modal's handler", () => {
  let closed = 0;
  let stopped = 0;
  const event = (key: string) => ({ key, stopPropagation: () => { stopped += 1; } });
  closePickerOnEscape(event("Escape"), () => { closed += 1; });
  assert.equal(closed, 1);
  assert.equal(stopped, 1);
  closePickerOnEscape(event("Enter"), () => { closed += 1; });
  assert.equal(closed, 1);
  assert.equal(stopped, 1);
});
