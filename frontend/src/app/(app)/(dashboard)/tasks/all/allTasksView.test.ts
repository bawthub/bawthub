import assert from "node:assert/strict";
import test from "node:test";
import { matchesTaskRowFilters, projectFilterOptions } from "@/lib/taskRowFilters";
import type { AllTasksRow } from "../_components/useTasksGrid";
import {
  DEFAULT_FILTERS,
  advancedFilterCount,
  filterAllTasks,
  filtersActive,
  projectOptionsFor,
  statusAndTimeRows,
  statusCounts,
  useAllTasksView,
} from "./allTasksView";

const NOW = Date.parse("2026-11-04T12:00:00Z");
const DAY = 86_400_000;

function row(over: Partial<AllTasksRow>): AllTasksRow {
  return {
    id: "id",
    shortId: "TASK-1",
    title: "t",
    status: "QUEUED",
    priority: "MEDIUM",
    agentBotId: null,
    project: null,
    labels: [],
    updatedAt: new Date(NOW).toISOString(),
    ...over,
  } as AllTasksRow;
}

const alpha = { id: "p1", name: "Alpha" } as AllTasksRow["project"];
const beta = { id: "p2", name: "Beta" } as AllTasksRow["project"];
const rows = [
  row({ id: "a", shortId: "TASK-10", title: "Fix the board", status: "IN_PROGRESS", agentBotId: "byte", project: alpha }),
  row({ id: "b", shortId: "TASK-11", title: "Old done", status: "COMPLETED", project: beta, updatedAt: new Date(NOW - 40 * DAY).toISOString() }),
  row({ id: "c", shortId: "TASK-12", title: "Queued thing", priority: "HIGH" }),
];
const ids = (r: AllTasksRow[]) => r.map((x) => x.id);

test("default filters show open tasks only", () => {
  assert.deepEqual(ids(filterAllTasks(rows, DEFAULT_FILTERS, NOW)), ["a", "c"]);
  assert.equal(filtersActive(DEFAULT_FILTERS), false);
});

test("each filter narrows the rows", () => {
  const all = { ...DEFAULT_FILTERS, status: "all" as const };
  assert.deepEqual(ids(filterAllTasks(rows, { ...all, time: "30d" }, NOW)), ["a", "c"]);
  assert.deepEqual(ids(filterAllTasks(rows, { ...all, project: "none" }, NOW)), ["c"]);
  assert.deepEqual(ids(filterAllTasks(rows, { ...all, project: "p2" }, NOW)), ["b"]);
  assert.deepEqual(ids(filterAllTasks(rows, { ...all, bot: "byte" }, NOW)), ["a"]);
  assert.deepEqual(ids(filterAllTasks(rows, { ...all, priority: "HIGH" }, NOW)), ["c"]);
  assert.deepEqual(ids(filterAllTasks(rows, { ...all, query: "  task-11 " }, NOW)), ["b"]);
  assert.deepEqual(ids(filterAllTasks(rows, { ...all, status: "closed" }, NOW)), ["b"]);
});

test("All Tasks and board row filters retain inline predicate parity for every combination", () => {
  const sample = [...rows,
    row({ id: "d", project: undefined, agentBotId: undefined, priority: "NONE", status: "WAITING" }),
    row({ id: "e", project: beta, agentBotId: "byte", priority: "HIGH", status: "FAILED" }),
  ];
  const before = structuredClone(sample);
  for (const project of ["all", "none", "p1", "p2", "unknown"]) {
    for (const bot of ["all", "byte", "unknown"]) {
      for (const priority of ["all", "NONE", "MEDIUM", "HIGH", "unknown"]) {
        const filters = { ...DEFAULT_FILTERS, status: "all" as const, project, bot, priority };
        // Independent oracle: the predicates previously in All Tasks.
        const expected = sample.filter((r) =>
          (project === "all" || (project === "none" ? !r.project : r.project?.id === project))
          && (bot === "all" || r.agentBotId === bot)
          && (priority === "all" || r.priority === priority));
        assert.deepEqual(filterAllTasks(sample, filters, NOW), expected);
        assert.deepEqual(sample.filter((r) => matchesTaskRowFilters(r, filters)), expected);
      }
    }
  }
  assert.deepEqual(sample, before);
});

test("shared row filters preserve status/time boundaries and local/server search composition", () => {
  const sample = [
    row({ id: "edge", title: "Needle", project: alpha, agentBotId: "byte", priority: "HIGH",
      updatedAt: new Date(NOW - DAY).toISOString() }),
    row({ id: "old", title: "Needle", project: alpha, agentBotId: "byte", priority: "HIGH",
      updatedAt: new Date(NOW - DAY - 1).toISOString() }),
    row({ id: "closed", title: "Needle", status: "COMPLETED", project: alpha, agentBotId: "byte", priority: "HIGH" }),
    row({ id: "server", project: alpha, agentBotId: "byte", priority: "HIGH" }),
    row({ id: "wrong-project", agentBotId: "byte", priority: "HIGH" }),
    row({ id: "wrong-bot", project: alpha, priority: "HIGH" }),
    row({ id: "wrong-priority", project: alpha, agentBotId: "byte" }),
  ];
  const filters = { ...DEFAULT_FILTERS, project: "p1", bot: "byte", priority: "HIGH", time: "1d", query: " NEEDLE " };
  const matches = new Set(sample.map((r) => r.id).filter((id) => id !== "edge"));
  assert.deepEqual(ids(filterAllTasks(sample, filters, NOW, matches)), ["edge", "server"]);
  assert.deepEqual(ids(filterAllTasks(sample, { ...filters, status: "closed" }, NOW, matches)), ["closed"]);
  assert.deepEqual(ids(filterAllTasks(sample, { ...filters, time: "unknown" }, NOW, matches)), ["edge", "old", "server"]);
});

test("search also hits tasks whose full text the server matched (TASK-1346)", () => {
  const all = { ...DEFAULT_FILTERS, status: "all" as const };
  const query = { ...all, query: "deep phrase" };
  // Rows hold only excerpts, so no local field contains the phrase.
  assert.deepEqual(ids(filterAllTasks(rows, query, NOW)), []);
  assert.deepEqual(ids(filterAllTasks(rows, query, NOW, new Set(["c", "b"]))), ["b", "c"]);
  // Server hits still respect the other filters.
  assert.deepEqual(ids(filterAllTasks(rows, { ...query, status: "open" }, NOW, new Set(["c", "b"]))), ["c"]);
  // Local matches still count while the server answer is pending.
  assert.deepEqual(ids(filterAllTasks(rows, { ...all, query: "board" }, NOW, undefined)), ["a"]);
});

test("project options follow status and time, sorted by name", () => {
  const open = projectOptionsFor(statusAndTimeRows(rows, DEFAULT_FILTERS, NOW));
  assert.deepEqual(open.map((o) => o.value), ["all", "none", "p1"]);
  const all = projectOptionsFor(statusAndTimeRows(rows, { ...DEFAULT_FILTERS, status: "all" }, NOW));
  assert.deepEqual(all.map((o) => o.label), ["All projects", "No project", "Alpha", "Beta"]);
});

test("All Tasks project options match the board, including deduplication and empty scopes", () => {
  const sample = [rows[1], rows[0], rows[2], row({ project: alpha }),
    row({ project: { ...beta!, name: "Aardvark" } })];
  const expected = [
    { value: "all", label: "All projects" },
    { value: "none", label: "No project" },
    { value: "p2", label: "Aardvark" },
    { value: "p1", label: "Alpha" },
  ];
  assert.deepEqual(projectOptionsFor(sample), expected);
  assert.deepEqual(projectFilterOptions(sample), expected);
  assert.deepEqual(projectOptionsFor([]), expected.slice(0, 2));
  // Picker scope still ignores project/bot/priority/query, but respects time.
  const filters = { ...DEFAULT_FILTERS, project: "p2", bot: "unknown", priority: "HIGH", query: "missing", time: "1d" };
  assert.deepEqual(projectOptionsFor(statusAndTimeRows(rows, filters, NOW)), [
    ...expected.slice(0, 2), { value: "p1", label: "Alpha" },
  ]);
});

test("counts and the changed-filter badge", () => {
  assert.deepEqual(statusCounts(rows), { open: 2, closed: 1, all: 3 });
  const f = { ...DEFAULT_FILTERS, project: "p1", bot: "byte" };
  assert.equal(advancedFilterCount(f), 2);
  assert.equal(filtersActive({ ...DEFAULT_FILTERS, query: "x" }), true);
  assert.equal(advancedFilterCount({ ...DEFAULT_FILTERS, query: "x", status: "all" }), 0);
});

test("Clear resets every filter and bumps clearCount so the search box remounts empty", () => {
  const store = useAllTasksView;
  store.getState().setFilter("query", "needle");
  store.getState().setFilter("project", "p1");
  const before = store.getState().clearCount;
  store.getState().clearFilters();
  assert.deepEqual(store.getState().filters, DEFAULT_FILTERS);
  assert.equal(store.getState().clearCount, before + 1);
});

test("labels narrow All Tasks by filter, by label: and by plain words", () => {
  const labeled = [row({ id: "a", title: "Dark mode", labels: ["bot idea"] }), row({ id: "b", title: "An idea" })];
  const find = (over: Partial<typeof DEFAULT_FILTERS>) => ids(filterAllTasks(labeled, { ...DEFAULT_FILTERS, ...over }, NOW));
  assert.deepEqual(find({ query: "idea" }), ["a", "b"]);
  assert.deepEqual(find({ query: 'label:"bot idea"' }), ["a"]);
  assert.deepEqual(find({ query: 'label:"bot idea" light' }), []);
  assert.deepEqual(find({ label: "bot idea" }), ["a"]);
  assert.equal(advancedFilterCount({ ...DEFAULT_FILTERS, label: "bot idea" }), 1);
});
