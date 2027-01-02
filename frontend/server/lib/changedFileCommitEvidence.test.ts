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

test("a worktree made under another mount is read with nothing discovered first", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const worktreesAbs = path.join(path.dirname(repos[0].abs), ".worktrees");
  const name = ".wt-backend-bot-TASK-7";
  const dir = path.join(worktreesAbs, name);
  git(repos[0].abs, "worktree", "add", "-q", "-b", "task-7", dir);
  const wired = repos.map((repo) => ({ ...repo, worktreeName: repo.id, worktreesAbs,
    worktreeRoots: ["/bridge/dev/.worktrees"] }));
  await writeFile(path.join(dir, "file.txt"), "branch\n");
  git(dir, "commit", "-qam", "on branch");
  const commit = git(dir, "rev-parse", "HEAD");
  const registration = path.basename(git(dir, "rev-parse", "--absolute-git-dir"));
  const gitDir = path.join(repos[0].abs, ".git", "worktrees", registration);
  await writeFile(path.join(dir, ".git"), `gitdir: /not-mounted-here/backend/.git/worktrees/${registration}\n`);
  const at = { path: `/bridge/dev/.worktrees/${name}/file.txt` };
  // The registration was used again for another folder: not this checkout's commit.
  await writeFile(path.join(gitDir, "gitdir"), "/not-mounted-here/.worktrees/.wt-backend-other/.git\n");
  assert.equal((await verifySnapshot(snapshot(0, "branch\n", at), wired)).state, "unknown");
  await writeFile(path.join(gitDir, "gitdir"), `/not-mounted-here/.worktrees/${name}/.git\n`);
  const committed = await verifySnapshot(snapshot(0, "branch\n", at), wired);
  assert.equal(committed.reason, "snapshot_in_worktree_branch");
  assert.equal(committed.commit_hash, commit);
  // An edit made there since then is not committed.
  await writeFile(path.join(dir, "file.txt"), "dirty\n");
  assert.equal((await verifySnapshot(snapshot(0, "dirty\n", { ...at, git_head_sha: commit }), wired)).state, "unknown");
});

test("commit first, record later: committed in the shared checkout and a live worktree", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const abs = repos[0].abs;
  const worktreesAbs = path.join(path.dirname(abs), ".worktrees");
  const dir = path.join(worktreesAbs, ".wt-backend-bot-TASK-6");
  git(abs, "worktree", "add", "-q", "-b", "task-6", dir);
  const wired = repos.map((repo) => ({ ...repo, worktreeName: repo.id, worktreesAbs,
    worktreeRoots: ["/bridge/dev/.worktrees"] }));
  await writeFile(path.join(dir, "file.txt"), "new\n");
  await writeFile(path.join(dir, "added.txt"), "added\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "in worktree");
  const commit = git(dir, "rev-parse", "HEAD");
  const late = { created_at: new Date(Date.now() + 31_000).toISOString(), git_head_sha: commit };
  const inWorktree = snapshot(0, "new\n", { ...late, path: "/bridge/dev/.worktrees/.wt-backend-bot-TASK-6/file.txt" });
  const live = await verifySnapshot(inWorktree, wired);
  assert.equal(live.state, "committed");
  assert.equal(live.commit_hash, commit);

  git(abs, "merge", "-q", "--ff-only", "task-6");
  const shared = snapshot(0, "new\n", late);
  const added = snapshot(0, "added\n", { ...late, path: "/bridge/dev/backend/added.txt", change_kind: "added", before_sha256: null });
  for (const file of [shared, added]) {
    const result = await verifySnapshot(file, wired);
    assert.equal(result.state, "committed");
    assert.equal(result.reason, "snapshot_in_recorded_head");
    assert.equal(result.commit_hash, commit);
  }
  // The recorded commit must hold these exact bytes: a dirty edit is still
  // pending, and one that was then reverted is never called committed.
  const dirty = snapshot(0, "dirty\n", late);
  await writeFile(path.join(abs, "file.txt"), "dirty\n");
  assert.equal((await verifySnapshot(dirty, wired)).state, "pending");
  git(abs, "checkout", "-q", "--", "file.txt");
  assert.equal((await verifySnapshot(dirty, wired)).state, "unknown");
  assert.equal((await verifySnapshot({ ...shared, git_head_sha: "f".repeat(40) }, wired)).state, "unknown");
});

test("one turn edits and commits: the recorded HEAD is older than the commit", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const abs = repos[0].abs;
  const worktreesAbs = path.join(path.dirname(abs), ".worktrees");
  const dir = path.join(worktreesAbs, ".wt-backend-bot");
  git(abs, "worktree", "add", "-q", "-b", "task-8", dir);
  const wired = repos.map((repo) => ({ ...repo, worktreeName: repo.id, worktreesAbs,
    worktreeRoots: ["/bridge/dev/.worktrees"] }));
  const late = { git_head_sha: git(abs, "rev-parse", "HEAD"), created_at: new Date(Date.now() + 5000).toISOString() };
  for (const [cwd, file] of [
    [abs, snapshot(0, "new\n", late)],
    [dir, snapshot(0, "new\n", { ...late, path: "/bridge/dev/.worktrees/.wt-backend-bot/file.txt" })],
  ] as const) {
    await writeFile(path.join(cwd, "file.txt"), "new\n");
    assert.notEqual((await verifySnapshot(file, wired)).state, "committed");
    git(cwd, "commit", "-qam", "same turn");
    const result = await verifySnapshot(file, wired);
    assert.equal(result.state, "committed");
    assert.equal(result.commit_hash, git(cwd, "rev-parse", "HEAD"));
    // Replaced by a later commit, then put back without committing.
    await writeFile(path.join(cwd, "file.txt"), "other\n");
    git(cwd, "commit", "-qam", "replaced");
    await writeFile(path.join(cwd, "file.txt"), "new\n");
    assert.notEqual((await verifySnapshot(file, wired)).state, "committed");
  }
});

test("a recorded commit undone by a reset proves nothing", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const abs = repos[0].abs;
  await writeFile(path.join(abs, "file.txt"), "new\n");
  git(abs, "commit", "-qam", "undone");
  const file = snapshot(0, "new\n", {
    created_at: new Date(Date.now() + 31_000).toISOString(), git_head_sha: git(abs, "rev-parse", "HEAD") });
  assert.equal((await verifySnapshot(file, repos)).state, "committed");
  git(abs, "reset", "-q", "--soft", "HEAD~1");
  assert.equal((await verifySnapshot(file, repos)).state, "pending");
  git(abs, "reset", "-q", "--hard");
  assert.equal((await verifySnapshot(file, repos)).state, "unknown");
});

test("a deletion recorded after its commit is committed", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const abs = repos[0].abs;
  git(abs, "rm", "-q", "file.txt"); git(abs, "commit", "-qm", "delete");
  const file = snapshot(0, "", { change_kind: "deleted", after_sha256: null,
    created_at: new Date(Date.now() + 31_000).toISOString(), git_head_sha: git(abs, "rev-parse", "HEAD") });
  assert.equal((await verifySnapshot(file, repos)).state, "committed");
});

test("container scratch paths are cleared, other unbound paths stay unknown", async (t) => {
  const { repos, snapshot } = await fixture(t);
  assert.equal((await verifySnapshot(snapshot(0, "x\n", { path: "/tmp/clone/file.txt" }), repos)).state, "cleared");
  assert.equal((await verifySnapshot(snapshot(0, "x\n", { path: "/srv/clone/file.txt" }), repos)).state, "unknown");
});

test("snapshots of one path share a history read and keep their own commits", async (t) => {
  const { repos, snapshot } = await fixture(t);
  const abs = repos[0].abs;
  const now = Math.floor(Date.now() / 1000);
  const commitAt = async (time: number, text: string) => {
    await writeFile(path.join(abs, "file.txt"), text);
    execFileSync("git", ["commit", "-qam", text.trim()], { cwd: abs,
      env: { ...process.env, GIT_AUTHOR_DATE: `@${time} +0000`, GIT_COMMITTER_DATE: `@${time} +0000` } });
    return git(abs, "rev-parse", "HEAD");
  };
  const at = (time: number) => new Date(time * 1000).toISOString();
  const first = await commitAt(now + 100, "one\n");
  await commitAt(now + 200, "two\n");
  const again = await commitAt(now + 300, "one\n");
  const result = await verifySnapshots([
    snapshot(0, "one\n", { id: "early", created_at: at(now + 50) }),
    snapshot(0, "one\n", { id: "late", created_at: at(now + 250) }),
    snapshot(0, "two\n", { id: "after", created_at: at(now + 250) }),
  ], repos);
  assert.equal(result.early.commit_hash, first);
  assert.equal(result.late.commit_hash, again);
  // "two" was committed before this snapshot, which the shared read must not count.
  assert.equal(result.after.state, "unknown");
});
