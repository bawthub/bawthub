import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm, rename } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { bindSnapshot, verifySnapshot, verifySnapshots, type SnapshotEvidenceInput } from "./changedFileCommitEvidence";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
async function fixture(t: test.TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "commit-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repos: Array<{ id: string; abs: string; captureRoots: string[] }> = [];
  for (const name of ["backend", "frontend"]) {
    const abs = path.join(root, name);
    await mkdir(abs);
    git(abs, "init", "-q");
    git(abs, "config", "user.name", "test");
    git(abs, "config", "user.email", "test@example.com");
    await writeFile(path.join(abs, "file.txt"), "base\n");
    git(abs, "add", "."); git(abs, "commit", "-qm", "base");
    repos.push({ id: name, abs, captureRoots: [`/bridge/dev/${name}`] });
  }
  const snapshot = (repo: number, after = "new\n", extra: Partial<SnapshotEvidenceInput> = {}): SnapshotEvidenceInput => ({
    id: String(repo), path: `/bridge/dev/${repos[repo].id}/file.txt`,
    created_at: new Date(Date.now() - 2000).toISOString(), change_kind: "modified",
    before_sha256: digest("base\n"), after_sha256: digest(after), ...extra,
  });
  return { repos, snapshot };
}

test("two-turn/two-repository commits have independent file/hash attribution", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const files = [snapshot(0), snapshot(1)];
  const hashes: string[] = [];
  for (const repo of repos) {
    await writeFile(path.join(repo.abs, "file.txt"), "new\n");
    git(repo.abs, "commit", "-qam", repo.id);
    hashes.push(git(repo.abs, "rev-parse", "HEAD"));
  }
  const result = await verifySnapshots(files, repos);
  files.forEach((file, index) => {
    assert.equal(result[file.id].state, "committed");
    assert.equal(result[file.id].commit_hash, hashes[index]);
    assert.equal(result[file.id].repo_id, repos[index].id);
  });
});

test("partial/failed commits stay pending; a requested action provides no proof", async (t) => {
  const { repos, snapshot } = await fixture(t);
  for (const repo of repos) await writeFile(path.join(repo.abs, "file.txt"), "new\n");
  git(repos[0].abs, "commit", "-qam", "only backend");
  const result = await verifySnapshots([snapshot(0), snapshot(1)], repos);
  assert.equal(result["0"].state, "committed");
  assert.equal(result["1"].state, "pending");
  assert.equal(result["1"].commit_hash, undefined);
});

test("later edits do not erase earlier commit proof or inherit it", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const first = snapshot(0);
  await writeFile(path.join(repos[0].abs, "file.txt"), "new\n");
  git(repos[0].abs, "commit", "-qam", "first");
  const hash = git(repos[0].abs, "rev-parse", "HEAD");
  await writeFile(path.join(repos[0].abs, "file.txt"), "later\n");
  assert.equal((await verifySnapshot(first, repos)).commit_hash, hash);
  assert.equal((await verifySnapshot(snapshot(0, "later\n"), repos)).state, "pending");
  git(repos[0].abs, "commit", "-qam", "later");
  assert.equal((await verifySnapshot(first, repos)).commit_hash, hash);
});

test("clean discarded/reverted snapshot is unknown, not committed", async (t) => {
  const { repos, snapshot } = await fixture(t);
  assert.equal((await verifySnapshot(snapshot(0), repos)).state, "unknown");
  // Content that existed before capture is not enough either.
  const prior = snapshot(0, "base\n", { created_at: new Date(Date.now() + 2000).toISOString() });
  assert.equal((await verifySnapshot(prior, repos)).state, "unknown");
});

test("deletion requires matching parent bytes, not just absent HEAD path", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const file = snapshot(0, "", { change_kind: "deleted", after_sha256: null });
  await rm(path.join(repos[0].abs, "file.txt"));
  assert.equal((await verifySnapshot(file, repos)).state, "pending");
  git(repos[0].abs, "commit", "-qam", "delete");
  assert.equal((await verifySnapshot(file, repos)).state, "committed");
  assert.equal((await verifySnapshot({ ...file, before_sha256: digest("different") }, repos)).state, "unknown");
});

test("rename checks both old and new path in one commit", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const file = snapshot(0, "base\n", { change_kind: "renamed", old_path: "/bridge/dev/backend/file.txt", path: "/bridge/dev/backend/renamed.txt" });
  await rename(path.join(repos[0].abs, "file.txt"), path.join(repos[0].abs, "renamed.txt"));
  git(repos[0].abs, "add", "-A"); git(repos[0].abs, "commit", "-qm", "rename");
  assert.equal((await verifySnapshot(file, repos)).state, "committed");
});

test("missing, truncated, binary, ambiguous and foreign repository evidence fail closed", async (t) => {
  const { repos, snapshot } = await fixture(t);
  for (const extra of [{ truncated: true }, { binary: true }, { after_sha256: null }, { path: "/elsewhere/backend/file.txt" }]) {
    assert.equal((await verifySnapshot(snapshot(0, "new\n", extra), repos)).state, "unknown");
  }
  assert.equal(bindSnapshot(snapshot(0), [...repos, { ...repos[0], id: "duplicate" }]), null);
  assert.equal(bindSnapshot(snapshot(0, "", { path: "/bridge/dev/backend/../frontend/file.txt" }), repos), null);
  assert.equal((await verifySnapshot(snapshot(0), [])).state, "unknown");
  assert.equal((await verifySnapshot(snapshot(0, "", { in_repo: false }), repos)).state, "not_applicable");
});

test("empty added files and literal pathspec characters are verified", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const file = snapshot(0, "", { path: "/bridge/dev/backend/[empty].txt", change_kind: "added", before_sha256: null });
  await writeFile(path.join(repos[0].abs, "[empty].txt"), "");
  git(repos[0].abs, "add", "-A"); git(repos[0].abs, "commit", "-qm", "empty file");
  assert.equal((await verifySnapshot(file, repos)).state, "committed");
});

test("task worktree edits resolve to their repository: merged, removed and live", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const worktreesAbs = path.join(path.dirname(repos[0].abs), ".worktrees");
  await mkdir(path.join(worktreesAbs, ".wt-backend-bot-TASK-1"), { recursive: true });
  const wired = repos.map((repo) => ({ ...repo, worktreeName: repo.id, worktreesAbs,
    worktreeRoots: ["/bridge/dev/.worktrees"] }));
  // A shorter repo name that prefixes another must not steal its worktrees.
  wired.push({ ...wired[0], id: "back", worktreeName: "back" });
  const at = (dir: string) => snapshot(0, "new\n", { path: `/bridge/dev/.worktrees/${dir}/file.txt` });
  assert.equal(bindSnapshot(at(".wt-backend-bot-TASK-1"), wired)?.repo.id, "backend");
  // Live worktree, not on main: still actionable.
  assert.equal((await verifySnapshot(at(".wt-backend-bot-TASK-1"), wired)).state, "unknown");
  // Worktree removed without the bytes reaching main: nothing left to commit.
  const removed = await verifySnapshot(at(".wt-backend-bot-TASK-2"), wired);
  assert.equal(removed.state, "cleared");
  assert.equal(removed.reason, "workspace_removed");
  // Landed on main: committed, by repository identity rather than the vanished path.
  await writeFile(path.join(repos[0].abs, "file.txt"), "new\n");
  git(repos[0].abs, "commit", "-qam", "landed");
  assert.equal((await verifySnapshot(at(".wt-backend-bot-TASK-2"), wired)).state, "committed");
  // Without a mounted worktrees directory, absence proves nothing.
  const unmounted = wired.map((repo) => ({ ...repo, worktreesAbs: path.join(worktreesAbs, "nope") }));
  assert.equal((await verifySnapshot(snapshot(1, "x\n", { path: "/bridge/dev/.worktrees/.wt-frontend-bot-TASK-3/file.txt" }), unmounted)).state, "unknown");
});

test("a live task worktree's own branch commit counts as committed", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const worktreesAbs = path.join(path.dirname(repos[0].abs), ".worktrees");
  const dir = path.join(worktreesAbs, ".wt-backend-bot-TASK-5");
  git(repos[0].abs, "worktree", "add", "-q", "-b", "task-5", dir);
  const wired = repos.map((repo) => ({ ...repo, worktreeName: repo.id, worktreesAbs,
    worktreeRoots: ["/bridge/dev/.worktrees"] }));
  const file = snapshot(0, "branch\n", { path: "/bridge/dev/.worktrees/.wt-backend-bot-TASK-5/file.txt" });
  assert.equal((await verifySnapshot(file, wired)).state, "unknown");
  await writeFile(path.join(dir, "file.txt"), "branch\n");
  git(dir, "commit", "-qam", "on branch");
  const result = await verifySnapshot(file, wired);
  assert.equal(result.state, "committed");
  assert.equal(result.reason, "snapshot_in_worktree_branch");
});

test("container scratch paths are cleared, other unbound paths stay unknown", async (t) => {
  const { repos, snapshot } = await fixture(t);
  assert.equal((await verifySnapshot(snapshot(0, "x\n", { path: "/tmp/clone/file.txt" }), repos)).state, "cleared");
  assert.equal((await verifySnapshot(snapshot(0, "x\n", { path: "/srv/clone/file.txt" }), repos)).state, "unknown");
});
