import assert from "node:assert/strict";
import test from "node:test";
import { workspaceDiffEntries, workspaceDocumentScope } from "./diffDocument";
import { repoFileIdentityKey, type WorkspaceFile, type WorkspaceFileAttribution } from "@/lib/repoWorkspace";

const file = (overrides: Partial<WorkspaceFile>): WorkspaceFile => ({
  repoId: "r1", repoKey: "k1", repoName: "bawthub", repoPath: "/repo",
  path: "src/a.ts", status: "M", staged: false, submodule: false, added: 3, deleted: 1,
  ...overrides,
});

function model(files: WorkspaceFile[]) {
  return Object.fromEntries(files.map((f) => [repoFileIdentityKey(f), f]));
}

test("staged and working-tree sides of one path stay distinct live sections", () => {
  const staged = file({ staged: true });
  const worktree = file({ staged: false });
  const entries = workspaceDiffEntries([repoFileIdentityKey(staged), repoFileIdentityKey(worktree)], model([staged, worktree]), {});
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((e) => e.sourceLabel), ["Live staged", "Live unstaged"]);
  assert.deepEqual(entries.map((e) => e.content?.queryKey), [["repos", "r1", "diff", "src/a.ts", true], ["repos", "r1", "diff", "src/a.ts", false]]);
  // TASK-1184: no refresh timer; the pushed workspace fingerprint refreshes them.
  assert.ok(entries.every((e) => e.content && !("activeRefetchMs" in e.content)));
});

test("a file listed under several rail groups renders once, in first-seen order", () => {
  const a = file({ path: "a.ts" });
  const b = file({ path: "b.ts", repoId: "r2", repoName: "llm-bawt" });
  const keys = [repoFileIdentityKey(a), repoFileIdentityKey(b), repoFileIdentityKey(a)];
  const entries = workspaceDiffEntries(keys, model([a, b]), {});
  assert.deepEqual(entries.map((e) => e.path), ["a.ts", "b.ts"]);
  assert.deepEqual(entries.map((e) => e.groupLabel), ["bawthub", "llm-bawt"]);
});

test("same path in two repositories never shares an id or cache key", () => {
  const a = file({});
  const b = file({ repoId: "r2", repoName: "llm-bawt" });
  const entries = workspaceDiffEntries([repoFileIdentityKey(a), repoFileIdentityKey(b)], model([a, b]), {});
  assert.notEqual(entries[0].id, entries[1].id);
  assert.notDeepEqual(entries[0].content?.queryKey, entries[1].content?.queryKey);
});

test("untracked/added files have zero deletions; truly unknown counts stay unknown", () => {
  const untracked = file({ path: "new.ts", status: "?", added: 10, deleted: null });
  const binary = file({ path: "img.png", status: "M", added: null, deleted: null });
  const renamed = file({ path: "new-name.ts", origPath: "old-name.ts", status: "R" });
  const entries = workspaceDiffEntries([untracked, binary, renamed].map(repoFileIdentityKey), model([untracked, binary, renamed]), {});
  assert.equal(entries[0].deletions, 0);
  assert.equal(entries[0].sourceLabel, "Live untracked");
  assert.equal(entries[0].changeKind, "untracked");
  assert.equal(entries[1].additions, null);
  assert.equal(entries[1].deletions, null);
  assert.equal(entries[2].oldPath, "old-name.ts");
  assert.equal(entries[2].changeKind, "renamed");
});

test("opening a file from an overlapping task group reads only that group's unique files", () => {
  const projection = {
    lens: "task" as const,
    groups: [
      { id: "task:a", kind: "task" as const, title: "TASK-A", fileKeys: ["shared", "a", "shared"], repoIds: ["r1"] },
      { id: "task:b", kind: "task" as const, title: "TASK-B", fileKeys: ["shared", "b"], repoIds: ["r1"] },
    ],
    visibleFileKeys: ["shared", "a", "b"],
  };
  assert.deepEqual(workspaceDocumentScope(projection, "task:a"), {
    groupId: "task:a", label: "TASK-A", fileKeys: ["shared", "a"],
  });
  assert.deepEqual(workspaceDocumentScope(projection, "task:b").fileKeys, ["shared", "b"]);
  assert.deepEqual(workspaceDocumentScope(projection, null).fileKeys, ["shared", "a", "b"]);
  assert.deepEqual(workspaceDocumentScope(projection, "removed").fileKeys, ["shared", "a", "b"]);
});

test("repository scope and staged side stay anchored to the clicked tree group", () => {
  const projection = {
    lens: "repo" as const,
    groups: [
      { id: "repo:r1", kind: "repository" as const, title: "bawthub", fileKeys: ["staged", "worktree"], repoIds: ["r1"] },
      { id: "repo:r2", kind: "repository" as const, title: "llm-bawt", fileKeys: ["other"], repoIds: ["r2"] },
    ],
    visibleFileKeys: ["staged", "worktree", "other"],
  };
  assert.deepEqual(workspaceDocumentScope(projection, "repo:r1").fileKeys, ["staged", "worktree"]);
  assert.deepEqual(workspaceDocumentScope(projection, "repo:r2").fileKeys, ["other"]);
});

test("ownership attribution is carried into the section", () => {
  const a = file({});
  const attribution: WorkspaceFileAttribution = {
    repoId: "r1", repoKey: "k1", path: "src/a.ts", staged: false, ownership: "shared", unmatchedChanges: 1,
    candidates: [{ turnId: "t", triggerMessageId: null, botId: "loopy", sessionId: null, createdAt: "", confidence: "exact", matchedChanges: 1, dirtyChanges: 2, candidateChanges: 1, dirtyCoverage: 0.5, candidateCoverage: 1, dirtyHunks: [1], exactTransition: true, finalSnapshot: true, prompt: null, truncated: false, taskAssociation: { status: "unique", task: { id: "x", shortId: "TASK-914" } } }],
  };
  const [entry] = workspaceDiffEntries([repoFileIdentityKey(a)], model([a]), { [repoFileIdentityKey(a)]: attribution });
  assert.equal(entry.ownership?.state, "shared");
  assert.deepEqual(entry.ownership?.candidates[0].taskLabels, ["TASK-914"]);
});
