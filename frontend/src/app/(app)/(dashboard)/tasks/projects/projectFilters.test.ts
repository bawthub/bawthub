import assert from "node:assert/strict";
import { test } from "node:test";
import { filterProjects, filterTasksByStatus, projectMatchesStatusFilter } from "./projectFilters";
import type { ProjectTask, ProjectWithTasks } from "./projectsView";

const task = (id: string, status: string, updatedAt = "2026-01-01T00:00:00Z") =>
  ({ id, shortId: id.toUpperCase(), title: `Title ${id}`, status, updatedAt }) as ProjectTask;
const project = (id: string, tasks: ProjectTask[]) =>
  ({ id, name: `Project ${id}`, updatedAt: "2026-01-01T00:00:00Z", tasks }) as ProjectWithTasks;

test("a linked task stays visible under a status filter that would hide it, with its project", () => {
  const done = task("task-1", "COMPLETED");
  assert.deepEqual(filterTasksByStatus([done], "open"), []);
  assert.deepEqual(filterTasksByStatus([done], "open", "task-1"), [done]);
  assert.equal(projectMatchesStatusFilter(project("a", [done]), "open"), false);
  assert.equal(projectMatchesStatusFilter(project("a", [done]), "open", "task-1"), true);
});

test("a project with no tasks counts as open", () => {
  assert.equal(projectMatchesStatusFilter(project("a", []), "open"), true);
  assert.equal(projectMatchesStatusFilter(project("a", []), "closed"), false);
});

test("search keeps only matching tasks, unless the project itself matches, newest match first", () => {
  const old = project("a", [task("task-1", "QUEUED"), task("other", "QUEUED")]);
  const recent = project("b", [task("task-12", "QUEUED", "2026-02-01T00:00:00Z")]);
  assert.deepEqual(filterProjects([old, recent], "task-1").map((p) => [p.id, p.tasks.length]), [["b", 1], ["a", 1]]);
  assert.equal(filterProjects([old], "project a")[0].tasks.length, 2);
});
