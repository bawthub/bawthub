import assert from "node:assert/strict";
import test from "node:test";
import type { AgentProject } from "@/app/tasks/api";
import type { AllTasksRow } from "../_components/useTasksGrid";
import { groupProjectTasks, unassignedHeading } from "./projectsView";

const project = (id: string, updatedAt: string) => ({ id, name: id, updatedAt, _count: { tasks: 99 } }) as AgentProject;
const row = (id: string, projectId: string | null, over: Partial<AllTasksRow> = {}) => ({
  id, shortId: id.toUpperCase(), title: id, status: "QUEUED", projectId, position: 0, dependsOnIds: [],
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...over,
}) as AllTasksRow;

test("rows are grouped under their projects in manual order, projects by latest activity", () => {
  const { projects, unassigned } = groupProjectTasks(
    [project("quiet", "2026-02-01T00:00:00.000Z"), project("busy", "2026-01-01T00:00:00.000Z"), project("empty", "2025-01-01T00:00:00.000Z")],
    [
      row("b", "busy", { position: 2, updatedAt: "2026-03-01T00:00:00.000Z" }),
      row("a", "busy", { position: 1 }),
      row("newer", "busy", { position: 1, createdAt: "2026-01-02T00:00:00.000Z" }),
      row("q", "quiet"),
      row("u1", null),
      row("u2", null),
      row("gone", "a-project-not-loaded-yet"),
    ],
  );
  assert.deepEqual(projects.map((p) => [p.id, p.tasks.map((t) => t.id), p._count?.tasks]),
    [["busy", ["newer", "a", "b"], 3], ["quiet", ["q"], 1], ["empty", [], 0]]);
  assert.deepEqual(unassigned.map((t) => t.id), ["u1", "u2"]);
});

test("dependencies come from the grid's own rows, and full-text matches are marked", () => {
  const { unassigned } = groupProjectTasks([], [
    row("a", null, { dependsOnIds: ["b", "deleted"] }),
    row("b", null, { status: "COMPLETED" }),
  ], new Set(["b"]));
  assert.deepEqual(unassigned[0].dependsOn, [{ id: "b", shortId: "B", title: "b", status: "COMPLETED" }]);
  assert.deepEqual(unassigned.map((t) => t.textMatch), [false, true]);
});

test("the unassigned heading says when there are more tasks than the page shows", () => {
  assert.equal(unassignedHeading(3, 10, 10), "Unassigned Tasks (3)");
  assert.equal(unassignedHeading(3, 10, undefined), "Unassigned Tasks (3)");
  assert.equal(unassignedHeading(40, 1000, 1200), "Unassigned Tasks (40, latest 1000 of 1200)");
});
