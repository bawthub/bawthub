import assert from "node:assert/strict";
import test from "node:test";
import type { RepoCommit, RepoCommits } from "./commits";
import { composeRows, type ComposeInput, type ComposeTree, type FileOwner } from "./compose";

const NOW = Date.UTC(2026, 0, 10);
const HOUR = 3_600_000;

function tree(id: string, files: Array<{ path: string; staged?: boolean; version?: string; age?: number }>, more: Partial<ComposeTree> = {}): ComposeTree {
  return {
    id, repoId: "repo", repoName: "repo", main: id === "repo", branch: id === "repo" ? "main" : `bot/${id}`, stale: false,
    files: files.map((file) => ({ path: file.path, staged: file.staged ?? false, added: 2, deleted: 1, version: file.version ?? `${id}:${file.path}`, mtime: NOW - (file.age ?? 0) })),
    ...more,
  };
}

const by = (bots: string[], task?: string, unmatchedChanges = 0): FileOwner => ({
  state: "matched", unmatchedChanges,
  candidates: bots.map((botId) => ({
    botId, confidence: "exact", taskAssociation: task ? { status: "unique" as const, task: { shortId: task } } : { status: "unassociated" as const },
  })),
});
const nobody: FileOwner = { state: "matched", unmatchedChanges: 1, candidates: [] };

function commit(hash: string, task: string | null, more: Partial<RepoCommit> = {}): RepoCommit {
  return {
    hash, subject: `${task ?? "chore"}: ${hash}`, author: "al", authoredAt: NOW - HOUR, committedAt: NOW - HOUR, task, pushed: false,
    files: [{ path: `${hash}.ts`, added: 5, deleted: 0 }], ...more,
  };
}

function rows(trees: ComposeTree[], owners: Record<string, FileOwner>, commits: Partial<RepoCommits> = {}, statuses: Record<string, string> = {}) {
  const input: ComposeInput = {
    trees, now: NOW,
    commits: new Map([["repo", { mainBranch: "main", open: [], unpushed: [], landed: [], ...commits }]]),
    owner: (treeId, file) => owners[`${treeId}/${file.path}${file.staged ? "+" : ""}`] ?? nobody,
    tasks: new Map(Object.entries(statuses).map(([shortId, status]) => [shortId, { shortId, id: shortId, title: `${shortId} title`, status }])),
  };
  return composeRows(input);
}

test("a task's edits and its waiting commits are one row counted once", () => {
  const [row, ...rest] = rows([tree("al", [{ path: "a.ts" }, { path: "one.ts" }])], { "al/a.ts": by(["al"], "TASK-1"), "al/one.ts": by(["al"], "TASK-1") }, {
    open: [{ branch: "al/x", treeId: "al", commits: [commit("one", "TASK-1")] }],
  });
  assert.equal(rest.length, 0);
  assert.deepEqual([row.state, row.fileKeys.length, row.commitCount, row.fileCount], ["editing", 2, 1, 2]);
});

test("a row carries every committed path, with those its task already landed", () => {
  const [open, done] = rows([tree("al", [{ path: "a.ts" }])], { "al/a.ts": by(["al"], "TASK-1") }, {
    open: [{ branch: "al/x", treeId: "al", commits: [commit("one", "TASK-1")] }],
    landed: [{ ...commit("two", "TASK-1"), pushed: true, release: null }, { ...commit("three", "TASK-2", { committedAt: NOW - 2 * HOUR }), pushed: true, release: null }],
  });
  assert.deepEqual([open.commitPaths, open.landed], [["one.ts", "two.ts"], 1]);
  assert.deepEqual(done.commitPaths, ["three.ts"]);
});

test("a closed task's commits still on a branch are unmerged, not merged", () => {
  const [row] = rows([], {}, { open: [{ branch: "x", treeId: null, commits: [commit("one", "TASK-1")] }] }, { "TASK-1": "COMPLETED" });
  assert.equal(row.state, "unmerged");
});

test("merged and released come only from the main branch and a tag", () => {
  const landed = [{ ...commit("one", "TASK-1"), pushed: true, release: "v1.0.0" }, { ...commit("two", "TASK-2"), pushed: true, release: null }];
  const found = Object.fromEntries(rows([], {}, { landed }, { "TASK-1": "IN_PROGRESS" }).map((row) => [row.task!.shortId, [row.state, row.release]]));
  assert.deepEqual(found, { "TASK-1": ["released", "v1.0.0"], "TASK-2": ["merged", null] });
});

test("a turn linked to two tasks proves the bot but no task", () => {
  const owner: FileOwner = { state: "matched", unmatchedChanges: 0, candidates: [{ botId: "al", confidence: "exact", taskAssociation: { status: "ambiguous" } }] };
  const [row] = rows([tree("al", [{ path: "a.ts" }])], { "al/a.ts": owner });
  assert.deepEqual([row.ownership, row.bots, row.task], ["known", ["al"], null]);
});

test("a match on the path alone is no owner", () => {
  const owner: FileOwner = { state: "matched", unmatchedChanges: 1, candidates: [{ botId: "al", confidence: "probable", taskAssociation: { status: "unassociated" } }] };
  assert.equal(rows([tree("al", [{ path: "a.ts" }])], { "al/a.ts": owner })[0].ownership, "none");
});

test("staging part of a file does not split it from its owner", () => {
  const [row, ...rest] = rows([tree("al", [{ path: "a.ts", staged: true }, { path: "a.ts", version: "other" }])], { "al/a.ts+": by(["al"]) });
  assert.equal(rest.length, 0);
  assert.deepEqual([row.ownership, row.unexplained, row.fileCount], ["known", 1, 1]);
});

test("the same unclaimed change in several copies is one row", () => {
  const same = { path: "gen.json", version: "same" };
  const [row, ...rest] = rows([tree("al", [same]), tree("byte", [same])], {});
  assert.equal(rest.length, 0);
  assert.deepEqual([row.ownership, row.fileKeys.length, row.fileCount, row.added], ["none", 2, 1, 2]);
});

test("edits left alone for an hour read as not committed", () => {
  const [row] = rows([tree("al", [{ path: "a.ts", age: 2 * HOUR }])], { "al/a.ts": by(["al"]) });
  assert.equal(row.state, "idle");
});

test("old commits nobody is on are leftovers, but uncommitted edits never are", () => {
  const old = commit("one", null, { committedAt: NOW - 10 * 24 * HOUR });
  const found = rows([tree("al", [{ path: "a.ts", age: 10 * 24 * HOUR }])], {}, { open: [{ branch: "x", treeId: null, commits: [old] }] });
  assert.deepEqual(found.map((row) => [row.commitCount, row.leftover]), [[0, false], [1, true]]);
});

test("a commit made by an app account names no owner", () => {
  const app = commit("one", "TASK-1", { author: "ci[bot]" });
  const [open] = rows([], {}, { open: [{ branch: "x", treeId: null, commits: [app] }] });
  assert.deepEqual([open.ownership, open.bots], ["none", []]);
  const [done] = rows([], {}, { landed: [{ ...app, pushed: true, release: null }, { ...commit("two", "TASK-1"), pushed: true, release: null }] });
  assert.deepEqual([done.ownership, done.bots], ["known", ["al"]]);
});

test("a script's edits in a bot's own copy are that bot's, under its branch's task", () => {
  const claim = { bot: "al", task: "TASK-1" };
  const [row, ...rest] = rows([tree("al", [{ path: "a.ts" }, { path: "b.ts" }], { claim })], { "al/b.ts": by(["al"], "TASK-1") });
  assert.equal(rest.length, 0, "joins what the records already prove");
  assert.deepEqual([row.ownership, row.bots, row.task?.shortId, row.state, row.unexplained], ["known", ["al"], "TASK-1", "editing", 0]);
  const [untasked] = rows([tree("al", [{ path: "a.ts" }], { claim: { bot: "al", task: null } })], {});
  assert.deepEqual([untasked.ownership, untasked.bots, untasked.task], ["known", ["al"], null]);
});

test("a recorded edit by another bot wins over whose copy it is in", () => {
  const [row] = rows([tree("al", [{ path: "a.ts" }], { claim: { bot: "al", task: "TASK-1" } })], { "al/a.ts": by(["byte"], "TASK-2") });
  assert.deepEqual([row.bots, row.task?.shortId], [["byte"], "TASK-2"]);
});

test("edits not checked yet are never credited to the copy's bot", () => {
  const [row] = rows([tree("al", [{ path: "a.ts" }], { claim: { bot: "al", task: "TASK-1" } })], { "al/a.ts": { state: "checking" } });
  assert.deepEqual([row.ownership, row.bots], ["checking", []]);
});

test("the main folder is nobody's copy", () => {
  const [row] = rows([tree("repo", [{ path: "a.ts" }], { claim: { bot: "al", task: "TASK-1" } })], {});
  assert.deepEqual([row.ownership, row.bots, row.task], ["none", [], null]);
});
