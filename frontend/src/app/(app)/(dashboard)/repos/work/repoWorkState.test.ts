import assert from "node:assert/strict";
import test from "node:test";
import type { WorkRow } from "@/lib/repoWork";
import { buildWorkspaceModel } from "../workspace/buildWorkspaceModel";
import { groupAction } from "../workspace/groupAction";
import { repoFileIdentityKey, type RepoWorkFrame, type WorkspaceCandidate, type WorkspaceFileAttribution, type WorkTreeFrame } from "@/lib/repoWorkspace";
import { mergeWorkFrame, savedAgain, workspaceData, type RepoWork } from "./repoWorkState";
import { rowGroup } from "./rowGroups";

const candidate = (botId: string, more: Partial<WorkspaceCandidate> = {}): WorkspaceCandidate => ({
  turnId: `turn-${botId}`, triggerMessageId: null, botId, sessionId: null, createdAt: "2026-01-01T00:00:00Z", confidence: "exact",
  matchedChanges: 1, dirtyChanges: 1, candidateChanges: 1, dirtyCoverage: 1, candidateCoverage: 1, dirtyHunks: [0], exactTransition: true,
  finalSnapshot: true, prompt: null, truncated: false, taskAssociation: { status: "unassociated" }, ...more,
});

function tree(id: string, owners: Record<string, { ownership: WorkspaceFileAttribution["ownership"]; bots: string[]; unmatched?: number }>, more: Partial<WorkTreeFrame> = {}): WorkTreeFrame {
  const copy = id !== "app";
  const identity = (path: string) => ({ repoId: id, repoKey: "app", path, staged: false });
  return {
    repo: { id, name: "app", path: copy ? `copies/${id}` : "app" }, kind: copy ? "worktree" : "repo", parentId: copy ? "app" : null,
    branch: copy ? "al/feature" : "main", upstream: null, ahead: 0, behind: 0, stale: false, turns: [],
    files: Object.keys(owners).map((path) => ({ ...identity(path), status: "M", submodule: false, version: "1", added: 1, deleted: 0, repoName: "app", repoPath: copy ? `copies/${id}` : "app", readOnly: copy })),
    attributions: Object.entries(owners).map(([path, owner]) => ({
      ...identity(path), ownership: owner.ownership, unmatchedChanges: owner.unmatched ?? 0, candidates: owner.bots.map((bot) => candidate(bot)),
    })),
    ...more,
  };
}

const work = (trees: WorkTreeFrame[]): RepoWork => ({
  generatedAt: "2026-01-01T00:00:00Z", updating: false, ready: true, warnings: [], rows: [], tasks: {}, trees,
  repos: [{ id: "app", name: "app", path: "app", createdAt: "", branch: "main", copies: 1, scratchFiles: 0, unreadable: 0, error: null, savedAt: null }],
});
const row = (ownership: WorkRow["ownership"], bots: string[], fileKeys: string[]): WorkRow => ({
  id: "row", repoId: "app", state: "editing", ownership, bots, task: null, title: "", detail: "", mainFolder: false, branch: "al/feature",
  fileKeys, commitPaths: [], commits: [], commitCount: 0, landed: 0, unexplained: 0, fileCount: 1, added: 0, deleted: 0, release: null, updatedAt: null, leftover: false, stale: false,
});
const key = (id: string, path: string) => repoFileIdentityKey({ repoId: id, repoKey: "app", path, staged: false });

function action(trees: WorkTreeFrame[], current: boolean, ownership: WorkRow["ownership"], bots: string[], keys: string[], more: Partial<WorkRow> = {}) {
  const data = workspaceData(work(trees), current);
  const model = buildWorkspaceModel(data.status, data.provenance);
  return groupAction(rowGroup({ ...row(ownership, bots, keys), ...more }, keys, model.attributionByKey), model.filesByKey, model.attributionByKey);
}

test("a verified bot's edits in its own copy can be requested, naming that copy", () => {
  const offered = action([tree("copy", { "a.ts": { ownership: "owned", bots: ["al"] } })], true, "known", ["al"], [key("copy", "a.ts")]);
  assert.equal(offered?.targetBotId, "al");
  assert.match(offered!.action, /^commit/);
  assert.deepEqual([offered!.files[0].repoPath, offered!.files[0].copyBranch], ["copies/copy", "al/feature"]);
});

const task = { id: "t1", shortId: "TASK-1", title: "Sample", status: "IN_PROGRESS" };

test("a request goes to the files' owner, not to the author of the task's earlier commit", () => {
  const vex = { "a.ts": { ownership: "owned" as const, bots: ["vex"] } };
  for (const [id, more] of [["copy", { task }], ["app", { task }], ["copy", {}]] as const) {
    const offered = action([tree(id, vex)], true, "known", ["al", "vex"], [key(id, "a.ts")], more);
    assert.match(offered!.action, /^commit/);
    assert.deepEqual([offered!.targetBotId, offered!.group.botIds], ["vex", ["vex"]]);
  }
});

test("a task's files with two owners are reviewed, wherever they are", () => {
  const files = { "a.ts": { ownership: "owned" as const, bots: ["al"] }, "b.ts": { ownership: "owned" as const, bots: ["vex"] } };
  for (const id of ["copy", "app"]) {
    assert.equal(action([tree(id, files)], true, "known", ["al", "vex"], [key(id, "a.ts"), key(id, "b.ts")], { task })?.action, "review");
  }
});

test("a branch name alone never offers a commit or a recipient", () => {
  const offered = action([tree("copy", { "a.ts": { ownership: "unattributed", bots: [], unmatched: 1 } })], true, "none", [], [key("copy", "a.ts")]);
  assert.deepEqual([offered?.action, offered?.targetBotId], ["find-owner", null]);
});

test("shared edits are reviewed, never committed", () => {
  assert.equal(action([tree("copy", { "a.ts": { ownership: "shared", bots: ["al", "byte"] } })], true, "shared", ["al", "byte"], [key("copy", "a.ts")])?.action, "review");
});

test("saved, dropped or unreadable data offers no commit", () => {
  const owned = { "a.ts": { ownership: "owned" as const, bots: ["al"] } };
  for (const [trees, current] of [[[tree("copy", owned)], false], [[tree("app", owned)], false], [[tree("copy", owned, { stale: true })], true]] as const) {
    assert.equal(action([...trees], current, "known", ["al"], [key(trees[0].repo.id, "a.ts")])?.action, "review");
  }
});

test("an owner that was never checked offers nothing", () => {
  assert.equal(action([tree("copy", { "a.ts": { ownership: "unattributed", bots: [] } })], true, "unavailable", [], [key("copy", "a.ts")]), null);
});

test("a later frame updates what it names, drops what it leaves out and keeps the rest", () => {
  const first = tree("app", { "a.ts": { ownership: "owned", bots: ["al"] } });
  const second = tree("copy", { "b.ts": { ownership: "owned", bots: ["al"] } });
  const frame = (more: Partial<RepoWorkFrame>): RepoWorkFrame => ({
    generatedAt: "2026-01-01T00:00:00Z", updating: false, ready: true, warnings: [], repos: [], rowIds: [], rows: [], treeIds: [], trees: [], ...more,
  });
  const before = mergeWorkFrame(undefined, frame({ treeIds: ["app", "copy"], trees: [first, second], tasks: {} }));
  const moved = { ...first, files: first.files.map((file) => ({ ...file, version: "2" })) };
  assert.deepEqual(savedAgain(before, [moved]).map((file) => file.path), ["a.ts"]);
  assert.deepEqual(savedAgain(before, [first]), []);
  const after = mergeWorkFrame(before, frame({ treeIds: ["app"], trees: [moved] }));
  assert.deepEqual(after.trees, [moved]);
});
