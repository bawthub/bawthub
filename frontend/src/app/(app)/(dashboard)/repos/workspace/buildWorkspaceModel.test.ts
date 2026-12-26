import assert from "node:assert/strict";
import test from "node:test";
import { buildWorkspaceModel, projectWorkspace } from "./buildWorkspaceModel";
import { repoFileIdentityKey, type WorkspaceProvenanceResponse, type WorkspaceStatusResponse } from "@/lib/repoWorkspace";

const status: WorkspaceStatusResponse = {
  fingerprint: "fp-1",
  generatedAt: "2026-08-04T00:00:00Z",
  totalFiles: 3,
  truncated: false,
  warnings: [],
  repos: [
    {
      repo: { id: "repo-a", name: "bawthub", path: "bawthub" },
      branch: "main",
      upstream: null,
      ahead: 0,
      behind: 0,
      files: [
        { repoId: "repo-a", repoKey: "bawthub", repoName: "bawthub", repoPath: "bawthub", path: "same.ts", status: "M", staged: false, submodule: false, added: 1, deleted: 1 },
        { repoId: "repo-a", repoKey: "bawthub", repoName: "bawthub", repoPath: "bawthub", path: "manual.ts", status: "?", staged: false, submodule: false, added: 3, deleted: null },
      ],
    },
    {
      repo: { id: "repo-b", name: "llm-bawt", path: "llm-bawt" },
      branch: "master",
      upstream: null,
      ahead: 0,
      behind: 0,
      files: [
        { repoId: "repo-b", repoKey: "llm-bawt", repoName: "llm-bawt", repoPath: "llm-bawt", path: "same.ts", status: "M", staged: false, submodule: false, added: 2, deleted: 0 },
      ],
    },
  ],
};

const provenance: WorkspaceProvenanceResponse = {
  generatedAt: "2026-08-04T00:00:01Z",
  statusFingerprint: "fp-1",
  warnings: [],
  truncated: false,
  tasks: {
    "task-1": { id: "task-1", shortId: "TASK-729", title: "Workspace", status: "IN_PROGRESS", agentBotId: "caid", project: null },
  },
  turns: [
    { turnId: "turn-1", triggerMessageId: "msg-1", botId: "caid", sessionId: null, createdAt: "2026-08-04T00:00:00Z", prompt: "Build the workspace" },
  ],
  files: [
    {
      repoId: "repo-a", repoKey: "bawthub", path: "same.ts", staged: false, ownership: "owned", unmatchedChanges: 0,
      candidates: [{ turnId: "turn-1", triggerMessageId: "msg-1", botId: "caid", sessionId: null, createdAt: "2026-08-04T00:00:00Z", confidence: "exact", matchedChanges: 2, dirtyChanges: 2, candidateChanges: 2, dirtyCoverage: 1, candidateCoverage: 1, dirtyHunks: [1], exactTransition: true, finalSnapshot: true, prompt: "Build the workspace", truncated: false, taskAssociation: { status: "unique", task: { id: "task-1", shortId: "TASK-729" } } }],
    },
    {
      repoId: "repo-b", repoKey: "llm-bawt", path: "same.ts", staged: false, ownership: "shared", unmatchedChanges: 0,
      candidates: [{ turnId: "turn-1", triggerMessageId: "msg-1", botId: "caid", sessionId: null, createdAt: "2026-08-04T00:00:00Z", confidence: "partial", matchedChanges: 1, dirtyChanges: 2, candidateChanges: 1, dirtyCoverage: 0.5, candidateCoverage: 1, dirtyHunks: [1], exactTransition: false, finalSnapshot: false, prompt: "Build the workspace", truncated: false, taskAssociation: { status: "unassociated" } }],
    },
    { repoId: "repo-a", repoKey: "bawthub", path: "manual.ts", staged: false, ownership: "unattributed", unmatchedChanges: 3, candidates: [] },
  ],
};

test("repository-qualified identities do not collide", () => {
  const model = buildWorkspaceModel(status, provenance);
  assert.equal(Object.keys(model.filesByKey).length, 3);
  assert.notEqual(
    repoFileIdentityKey(status.repos[0].files[0]),
    repoFileIdentityKey(status.repos[1].files[0]),
  );
});

test("one turn spans repositories and task aggregation deduplicates", () => {
  const model = buildWorkspaceModel(status, provenance);
  const turn = model.turnGroups.find((group) => group.id === "turn:turn-1");
  assert.deepEqual(turn?.repoIds.sort(), ["repo-a", "repo-b"]);
  assert.equal(turn?.fileKeys.length, 2);
  const task = model.taskGroups.find((group) => group.id === "task:task-1");
  assert.equal(task?.fileKeys.length, 1);
});

test("unresolved or stale provenance does not claim changes are unattributed", () => {
  for (const pending of [undefined, { ...provenance, statusFingerprint: "old-fingerprint" }]) {
    const model = buildWorkspaceModel(status, pending);
    assert.equal(model.taskGroups.length, 0);
    assert.equal(model.turnGroups.length, 0);
    assert.equal(Object.keys(model.filesByKey).length, 3);
    assert.equal(model.repoGroups.length, 2);
  }
});

test("No task and Unattributed remain distinct", () => {
  const model = buildWorkspaceModel(status, provenance);
  assert.ok(model.taskGroups.some((group) => group.kind === "no-task"));
  assert.ok(model.taskGroups.some((group) => group.kind === "unattributed"));
});

test("turn lens includes shared and unattributed decision groups", () => {
  const model = buildWorkspaceModel(status, provenance);
  const projection = projectWorkspace(model, "turn", {});
  assert.ok(projection.groups.some((group) => group.kind === "shared"));
  assert.ok(projection.groups.some((group) => group.kind === "unattributed"));
  assert.equal(new Set(projection.visibleFileKeys).size, 3);
});

test("clean worktrees are hidden from the default view but counted and recoverable (TASK-2328)", () => {
  const clean = (id: string, branch: string) => ({
    repo: { id, name: `llm-bawt · ${id}`, path: `.worktrees/${id}` },
    kind: "worktree" as const, parentId: "repo-b", owner: null,
    branch, upstream: null, ahead: 0, behind: 0, files: [],
  });
  const model = buildWorkspaceModel({ ...status, repos: [...status.repos, clean("wt-1", "al/TASK-1"), clean("wt-2", "al/TASK-2")] }, provenance);

  const all = projectWorkspace(model, "all", {});
  assert.deepEqual(all.groups.map((group) => group.id), ["repo:repo-a", "repo:repo-b"]);
  assert.equal(all.hiddenCleanCount, 2);

  const shown = projectWorkspace(model, "all", { showClean: true });
  assert.equal(shown.groups.length, 4);
  assert.equal(shown.hiddenCleanCount, 0);

  // An explicitly chosen repository still opens, even when it is clean.
  assert.deepEqual(projectWorkspace(model, "repo", { repoId: "wt-2" }).groups.map((group) => group.id), ["repo:wt-2"]);
  assert.equal(projectWorkspace(model, "repo", {}).hiddenCleanCount, 2);
});
