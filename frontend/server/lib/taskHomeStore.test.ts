import assert from "node:assert/strict";
import test from "node:test";
import { readTaskHome, taskHomeExcerpt } from "./taskHomeStore";

const row = (id: string, extra = {}) => ({
  id, shortId: `TASK-${id}`, title: `Task ${id}`, status: "IN_PROGRESS",
  updatedAt: new Date("2026-11-15T00:00:00Z"), focusRank: null,
  outcome: null, response: null as string | null, blockedReason: null, waitingReason: null, ...extra,
});
function database(recent: ReturnType<typeof row>[], focus: ReturnType<typeof row>[] = []) {
  const queries: Record<string, unknown>[] = [];
  const db = { agentTask: {
    findMany: async (query: { where: { focusRank?: unknown } }) => {
      queries.push(query);
      return query.where.focusRank ? focus : recent;
    },
    groupBy: async ({ where }: { where: { status: { in: string[] } } }) =>
      ["IN_PROGRESS", "WAITING", "BUG", "NEEDS_USER", "BLOCKED", "REVIEW"].map((status, i) => ({
        status, _count: { _all: i + 1 },
      })).filter(({ status }) => where.status.in.includes(status)),
  } };
  return { db: db as unknown as Parameters<typeof readTaskHome>[1], queries };
}

test("digest reads bounded current tasks, merges focus once and preserves lane counts", async () => {
  const focused = row("1", { focusRank: 0 });
  const { db, queries } = database([row("2"), focused, row("3"), row("4")], [focused]);
  const result = await readTaskHome(4, db);
  // Home links to the board lanes: Doing is active-only, bugs join Blocked,
  // and neither Waiting nor Review, which its coordinator checks, needs the user.
  assert.deepEqual(result.counts, { doing: 1, "needs-you": 4, blocked: 8 });
  assert.deepEqual(result.tasks.map((task) => task.id), ["1", "2", "3", "4"]);
  assert.equal(result.tasks[0].focused, true);
  assert.equal(result.tasks[1].focused, false);
  assert.equal(result.tasks[1].summary, "Open task for details.");
  assert.deepEqual(queries[0].where, { status: { not: "DELETED" }, archivedAt: null });
  assert.equal(queries[0].take, 4);
  assert.deepEqual(queries[0].orderBy, [{ updatedAt: "desc" }, { id: "desc" }]);
  assert.equal(queries[1].take, 3);
  assert.deepEqual(queries[1].orderBy, [{ focusRank: "asc" }, { focusedAt: "asc" }, { id: "asc" }]);
  assert.doesNotMatch(JSON.stringify(result), /response|focusRank|actorId|activities/);
});

test("a narrow digest keeps focus order and reserves room for recent work", async () => {
  const first = row("1", { focusRank: 0 });
  const second = row("2", { focusRank: 1 });
  const { db, queries } = database([row("3"), row("4"), row("5")], [first, second]);
  assert.deepEqual((await readTaskHome(3, db)).tasks.map((task) => task.id), ["1", "2", "3"]);
  assert.equal(queries[1].take, 2);
  const single = database([row("3")], [first]);
  assert.equal((await readTaskHome(1, single.db)).tasks[0].id, "1");
  assert.equal(single.queries[1].take, 1);
});

test("blockers and waits override old outcomes; unfinished goals are not claimed as shipped", async () => {
  const { db } = database([
    row("1", { status: "BLOCKED", blockedReason: "Need account access.", outcome: "Old outcome" }),
    row("2", { status: "WAITING", waitingReason: "Restart queued.", response: "Old response" }),
    row("3", { status: "COMPLETED", outcome: "The page updates live.", response: "Long technical receipt" }),
    row("4", { outcome: "Make the page smaller." }),
    row("5", { outcome: "Goal", response: "**Next:** Verify the preview.\n\nLong receipt" }),
  ]);
  const result = await readTaskHome(5, db);
  assert.deepEqual(result.tasks.map((task) => [task.summaryLabel, task.summary]), [
    ["Blocker", "Need account access."], ["Waiting", "Restart queued."],
    ["Outcome", "The page updates live."], ["Goal", "Make the page smaller."],
    ["Update", "Next: Verify the preview."],
  ]);
});

test("empty state and repeated edits keep a single current task, not audit rows", async () => {
  assert.deepEqual((await readTaskHome(4, database([]).db)).tasks, []);
  const current = row("1", { response: "Original update." });
  const { db } = database([current]);
  assert.equal((await readTaskHome(4, db)).tasks[0].summary, "Original update.");
  current.response = "New update.";
  const result = await readTaskHome(4, db);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].summary, "New update.");
});

test("excerpts are plain text, bounded and visibly disclose shortening", () => {
  assert.equal(taskHomeExcerpt(null), "");
  assert.equal(taskHomeExcerpt("**Done:** [open page](/tasks)\n\nFull receipt"), "Done: open page");
  assert.equal(taskHomeExcerpt("```sh\nsecret command\n```\nUseful update"), "Useful update");
  const shortened = taskHomeExcerpt("A readable update ".repeat(30));
  assert.ok(shortened.length <= 120);
  assert.ok(shortened.endsWith("…"));
  assert.doesNotMatch(shortened, /[<>]/);
});
