import assert from "node:assert/strict";
import test from "node:test";
import type { WorkRepo, WorkRow } from "@/lib/repoWork";
import { boardSections, findRow, NO_FILTERS, openSummary, rowStatus, UNKNOWN_BOT } from "./filters";
import type { RepoWork } from "./repoWorkState";

const repo = (id: string): WorkRepo => ({ id, name: id, path: id, createdAt: "", branch: "main", copies: 1, scratchFiles: 0, unreadable: 0, error: null, savedAt: null });
const row = (id: string, more: Partial<WorkRow> = {}): WorkRow => ({
  id, repoId: "app", state: "editing", ownership: "known", bots: ["al"], task: null, title: id, detail: "", mainFolder: false, branch: null,
  fileKeys: [], commitPaths: [], commits: [], commitCount: 0, landed: 0, unexplained: 0, fileCount: 1, added: 1, deleted: 0, release: null,
  updatedAt: null, leftover: false, stale: false, ...more,
});
const work = (rows: WorkRow[], repos = [repo("app"), repo("docs")]): RepoWork => ({ generatedAt: "", updating: false, ready: true, warnings: [], repos, rows, trees: [], tasks: {} });

test("a repository with many scratch files never hides a later repository's work", () => {
  const board = boardSections(work([row("late", { repoId: "docs" })], [{ ...repo("app"), scratchFiles: 80_000 }, repo("docs")]), null, NO_FILTERS);
  assert.deepEqual(board.sections.map((section) => section.rows.length), [0, 1]);
  assert.equal(board.openCount, 1);
});

test("leftovers and landed work are listed apart from open work", () => {
  const board = boardSections(work([row("open"), row("old", { state: "unmerged", leftover: true }), row("done", { state: "merged" })]), null, NO_FILTERS);
  assert.equal(board.openCount, 1);
  assert.deepEqual(board.sections[0].leftovers.map((item) => item.id), ["old"]);
  assert.deepEqual(board.recent.map((item) => item.id), ["done"]);
});

test("search reaches files, commits, tasks and bots; every word must match", () => {
  const rows = [
    row("a", { fileKeys: ["copy\u00000\u0000src/deep/panel.ts"], bots: ["byte"] }),
    row("b", { commits: [{ hash: "abc1234f", subject: "Tidy menus" }], task: { shortId: "TASK-9", id: null, title: null, status: null } }),
  ];
  const find = (query: string) => boardSections(work(rows), null, { ...NO_FILTERS, query }).sections[0].rows.map((item) => item.id);
  assert.deepEqual(find("deep/panel byte"), ["a"]);
  assert.deepEqual(find("abc1234"), ["b"]);
  assert.deepEqual(find("task-9 menus"), ["b"]);
  assert.deepEqual(find("task-9 byte"), []);
});

test("search reaches committed files the row does not name, open and landed", () => {
  const commitPaths = Array.from({ length: 48 }, (_, index) => `src/part-${index}.ts`);
  const board = boardSections(work([
    row("mixed", { fileKeys: ["copy\u00000\u0000src/edited.ts"], commitPaths, detail: "edited.ts" }),
    row("landed", { state: "merged", commitPaths, detail: "part-0.ts, part-1.ts, part-2.ts +45" }),
    row("other"),
  ]), null, { ...NO_FILTERS, query: "part-47.ts" });
  assert.deepEqual(board.sections[0].rows.map((item) => item.id), ["mixed"]);
  assert.deepEqual(board.recent.map((item) => item.id), ["landed"]);
});

test("work without a proven owner is found under Unknown and counted as unclaimed", () => {
  const rows = [row("known"), row("nobody", { ownership: "none", bots: [], branch: "al/guess" })];
  assert.deepEqual(boardSections(work(rows), null, { ...NO_FILTERS, bot: UNKNOWN_BOT }).sections[0].rows.map((item) => item.id), ["nobody"]);
  assert.equal(openSummary(rows), "1 editing · 1 unclaimed");
});

test("landed work keeps its Git status even when its author is unknown", () => {
  assert.equal(rowStatus(row("x", { state: "released", ownership: "none", bots: [] })), "Released");
});

test("a link to a task's work still opens it after it lands", () => {
  const done = row("done:app:TASK-1", { state: "merged" });
  assert.equal(findRow([done], "task:app:TASK-1"), done);
  assert.equal(findRow([done], "edit:copy:none"), null);
});
