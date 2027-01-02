import assert from "node:assert/strict";
import test from "node:test";
import { SNAPSHOT_SOURCE_LABEL, snapshotDiffEntries, snapshotEntryId } from "./diffDocument";
import type { ChangedFileEntry } from "./types";

const file = (turn_id: string, path: string, overrides: Partial<ChangedFileEntry> = {}): ChangedFileEntry => ({
  turn_id, path, repo_key: "k-bawthub", repo_label: "bawthub",
  snapshot_version: `v-${turn_id}`, binary: false, truncated: false,
  has_content: true, change_kind: "modified", commit_state: "pending",
  additions: 2, deletions: 1, created_at: `2026-09-25T10:0${turn_id.length}:00Z`,
  ...overrides,
});

test("mounted scratch paths keep their real folder without guessing from display labels", () => {
  const paths = ["/home/bridge/dev/.agent-work/scratch/site/a.ts", "/tmp/site/a.ts", "/repos/site/../a.ts", "/repos/site/.git/config"];
  const entries = snapshotDiffEntries([{ key: "all", label: "All", files: paths.map((path, i) => file(`t${i}`, path, { in_repo: false })) }]);
  assert.deepEqual(entries.filter((entry) => entry.disk).map((entry) => entry.disk), [{ repoId: null, path: ".agent-work/scratch/site/a.ts" }]);
});

test("same path in two repos and two turns stays four distinct sections", () => {
  const entries = snapshotDiffEntries([{ key: "all", label: "All", files: [
    file("t1", "src/a.ts"),
    file("t22", "src/a.ts"),
    file("t1", "src/a.ts", { repo_key: "k-llm", repo_label: "llm-bawt" }),
    file("t22", "src/a.ts", { repo_key: "k-llm", repo_label: "llm-bawt" }),
  ] }]);
  assert.equal(new Set(entries.map((e) => e.id)).size, 4);
  assert.deepEqual(entries.map((e) => e.repoLabel), ["bawthub", "bawthub", "llm-bawt", "llm-bawt"]);
  assert.match(entries[0].snapshotLabel ?? "", /^Turn version 1 of 2/);
  assert.match(entries[1].snapshotLabel ?? "", /^Turn version 2 of 2/);
  // Content keys stay disjoint per turn/repo — never a merged net patch.
  assert.equal(new Set(entries.map((e) => JSON.stringify(e.content?.queryKey))).size, 4);
});

test("sources are labelled as saved snapshots and read the immutable endpoint key", () => {
  const [entry] = snapshotDiffEntries([{ key: "s", label: "Current turn", files: [file("t1", "a.ts")] }]);
  assert.equal(entry.sourceLabel, SNAPSHOT_SOURCE_LABEL);
  assert.equal(entry.source.kind, "snapshot");
  assert.deepEqual(entry.content?.queryKey, ["turn-file-diff", "t1", "k-bawthub", "a.ts"]);
  assert.equal(entry.content?.staleTime, Infinity);
});

test("a snapshot present in two scopes renders once; section groups keep scope context", () => {
  const shared = file("t1", "a.ts");
  const entries = snapshotDiffEntries([
    { key: "current", label: "Current turn", files: [shared] },
    { key: "other", label: "Other files", files: [shared, file("t0", "b.ts")] },
  ]);
  assert.deepEqual(entries.map((e) => e.path), ["a.ts", "b.ts"]);
  assert.deepEqual(entries.map((e) => e.groupLabel), ["Current turn · bawthub", "Other files · bawthub"]);
});

test("ignored, scratch, committed, rename, binary and content-less rows stay informative", () => {
  const entries = snapshotDiffEntries([{ key: "s", label: "S", files: [
    file("t1", "ignored.ts", { ignored: true }),
    file("t1", "/tmp/scratch.md", { in_repo: false, repo_label: null, repo_key: "" }),
    file("t1", "done.ts", { commit_state: "committed", commit_evidence: { commit_hash: "abcdef1234567" } }),
    file("t1", "new/name.ts", { change_kind: "renamed", old_path: "old/name.ts" }),
    file("t1", "logo.png", { binary: true, has_content: false, additions: null, deletions: null }),
    file("t1", "gone.ts", { has_content: false }),
  ] }]);
  const byPath = new Map(entries.map((e) => [e.path, e]));
  assert.match(byPath.get("ignored.ts")!.statusLabel!, /Ignored/);
  assert.match([...byPath.values()].find((e) => e.path.includes("scratch"))!.statusLabel!, /Scratch/);
  assert.match(byPath.get("done.ts")!.statusLabel!, /Committed abcdef12/);
  assert.equal(byPath.get("new/name.ts")!.oldPath, "old/name.ts");
  assert.equal(byPath.get("logo.png")!.content, null);
  assert.equal(byPath.get("logo.png")!.binary, true);
  assert.equal(byPath.get("logo.png")!.additions, null);
  assert.equal(byPath.get("gone.ts")!.content, null);
});

test("ids include turn, repo and captured version, never just the path", () => {
  const a = file("t1", "a.ts");
  assert.notEqual(snapshotEntryId(a), snapshotEntryId({ ...a, snapshot_version: "other" }));
  assert.notEqual(snapshotEntryId(a), snapshotEntryId({ ...a, turn_id: "t2" }));
  assert.notEqual(snapshotEntryId(a), snapshotEntryId({ ...a, repo_key: "x" }));
});

test("TASK-1275: same path in canonical and isolated workspaces is two files, not two turn versions", () => {
  const resolved = { identity_status: "resolved" as const, workspace_repo_id: "repo-hub", repo_relative_path: "src/a.ts" };
  const entries = snapshotDiffEntries([{ key: "all", label: "All", files: [
    file("t1", "/a/bawthub/src/a.ts", { ...resolved, repo_key: "canonical:repo-hub", workspace_id: "canonical:repo-hub", workspace_kind: "canonical" }),
    file("t1", "/b/wt/src/a.ts", { ...resolved, repo_key: "ws-1", repo_label: ".caid-wt", workspace_id: "ws-1", workspace_kind: "isolated", git_branch: "task-1275" }),
  ] }]);
  assert.equal(entries.length, 2);
  assert.ok(entries.every((entry) => entry.snapshotLabel === null));
  assert.ok(entries[1].statusLabel?.startsWith("isolated · task-1275"));
  assert.equal(entries[0].statusLabel, null);
});
