import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import {
  aheadBehind,
  discoverWorktrees,
  isWorktreeId,
  parseWorktreePorcelain,
  worktreeId,
  worktreeOwnership,
  worktreeParentId,
  type GitRunner,
} from "./repoWorktrees";

const git: GitRunner = (cwd, args) => new Promise((resolve) => {
  execFile("git", args, { cwd }, (error, stdout, stderr) => {
    resolve({ stdout: String(stdout), stderr: String(stderr), code: error ? 1 : 0 });
  });
});

function sh(cwd: string, ...args: string[]) {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd, stdio: "pipe" });
}

test("porcelain parsing keeps branch, detached, bare, locked and prunable records", () => {
  const records = parseWorktreePorcelain([
    "worktree /root/main", "HEAD aaa", "branch refs/heads/master", "",
    "worktree /root/.wt-main-al", "HEAD bbb", "branch refs/heads/al/TASK-12-thing", "",
    "worktree /root/detached", "HEAD ccc", "detached", "",
    "worktree /root/locked", "HEAD ddd", "detached", "locked test-snapshot pid 1", "",
    "worktree /root/gone", "HEAD eee", "branch refs/heads/x", "prunable gitdir file points to non-existent location", "",
    "worktree /root/bare.git", "bare", "",
  ].join("\n"));
  assert.equal(records.length, 6);
  assert.deepEqual(records[1], {
    path: "/root/.wt-main-al", head: "bbb", branch: "al/TASK-12-thing",
    bare: false, detached: false, locked: false, prunable: false,
  });
  assert.equal(records[2].detached, true);
  assert.equal(records[2].branch, null);
  assert.equal(records[3].locked, true);
  assert.equal(records[4].prunable, true);
  assert.equal(records[5].bare, true);
});

test("owner and task come from the branch convention, then the checkout name", () => {
  assert.deepEqual(worktreeOwnership("al/TASK-1275-codex-alias", ".wt-llm-bawt-al", "llm-bawt"), { owner: "al", task: "TASK-1275" });
  assert.deepEqual(worktreeOwnership(null, ".wt-llm-bawt-nova", "llm-bawt"), { owner: "nova", task: null });
  assert.deepEqual(worktreeOwnership("feature", ".wt-llm-bawt-1362", "llm-bawt"), { owner: null, task: null });
  assert.deepEqual(worktreeOwnership("rook/task1362", "elsewhere", "llm-bawt"), { owner: null, task: null });
});

for (const [branch, dirname, owner, task] of [
  ["al/TASK-1884-discovery", ".wt-llm-bawt-al-TASK-1884", "al", "TASK-1884"],
  [null, ".wt-llm-bawt-al-TASK-1884", "al", "TASK-1884"],
  [null, ".wt-llm-bawt-bot-with-hyphens-TASK-1884", "bot-with-hyphens", "TASK-1884"],
  ["bot-with-hyphens/TASK-1884", ".wt-llm-bawt-bot-with-hyphens", "bot-with-hyphens", "TASK-1884"],
  ["al/TASK-1884-fix", "unconventional-checkout", "al", "TASK-1884"],
  [null, "unconventional-checkout", null, null],
  ["byte/TASK-1884-fix", ".wt-llm-bawt-al", null, null],
  ["byte/TASK-1884-fix", ".wt-llm-bawt-al-TASK-1884", null, null],
  ["al/TASK-1885-fix", ".wt-llm-bawt-al-TASK-1884", null, null],
  ["main", ".wt-llm-bawt-al-TASK-1884", null, null],
  ["main", ".wt-llm-bawt-al", null, null],
  ["feature/TASK-1884-lookalike", ".wt-llm-bawt-al", null, null],
  ["al/TASK-01884-invalid", ".wt-llm-bawt-al", null, null],
  ["al/TASK-1884-lookalike/extra", ".wt-llm-bawt-al-TASK-1884", null, null],
  ["al/TASK-1884-fix", ".wt-llm-bawt-al-TASK-01884", null, null],
  ["al/TASK-1884-fix", ".wt-llm-bawt-al-TASK-18840", null, null],
  [null, ".wt-llm-bawt-al-TASK-1884-extra", null, null],
  [null, ".wt-llm-bawt-al-TASK-0", null, null],
  [null, ".wt-llm-bawt-1362-TASK-1884", null, null],
] as const) {
  test(`ownership cross-check: ${branch ?? "detached"} in ${dirname}`, () => {
    assert.deepEqual(worktreeOwnership(branch, dirname, "llm-bawt"), { owner, task });
  });
}

test("worktree ids are stable, URL-safe and carry their parent", () => {
  const id = worktreeId("cmrepo1", "/host/dev/.wt-x");
  assert.equal(id, worktreeId("cmrepo1", "/host/dev/.wt-x"));
  assert.notEqual(id, worktreeId("cmrepo1", "/host/dev/.wt-y"));
  assert.match(id, /^[A-Za-z0-9-]+$/);
  assert.equal(isWorktreeId(id), true);
  assert.equal(worktreeParentId(id), "cmrepo1");
  assert.equal(worktreeParentId("cmrepo1"), null);
});

let root: string;
let outside: string;
let main: string;

before(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), "repo-worktrees-")));
  outside = await realpath(await mkdtemp(path.join(os.tmpdir(), "repo-worktrees-outside-")));
  main = path.join(root, "proj");
  execFileSync("git", ["init", "--quiet", "-b", "main", main]);
  await writeFile(path.join(main, "a.txt"), "a\n");
  sh(main, "add", "a.txt");
  sh(main, "commit", "--quiet", "-m", "init");
  sh(main, "worktree", "add", "--quiet", "-b", "al/TASK-7-wt", path.join(root, ".wt-proj-al"));
  sh(main, "worktree", "add", "--quiet", "-b", "al/TASK-8-second", path.join(root, ".wt-proj-al-TASK-8"));
  sh(main, "worktree", "add", "--quiet", "--detach", path.join(root, ".wt-proj-al-TASK-10"));
  sh(main, "worktree", "add", "--quiet", "-b", "byte/TASK-11-mismatch", path.join(root, ".wt-proj-al-TASK-11"));
  sh(main, "worktree", "add", "--quiet", "--detach", path.join(root, ".wt-proj-al-TASK-12"));
  sh(main, "worktree", "lock", "--reason", "gate", path.join(root, ".wt-proj-al-TASK-12"));
  sh(main, "worktree", "add", "--quiet", "--detach", path.join(root, ".wt-proj-locked"));
  sh(main, "worktree", "lock", "--reason", "gate", path.join(root, ".wt-proj-locked"));
  sh(main, "worktree", "add", "--quiet", "--detach", path.join(root, ".wt-proj-gone"));
  await rm(path.join(root, ".wt-proj-gone"), { recursive: true, force: true });
  sh(main, "worktree", "add", "--quiet", "--detach", path.join(outside, "elsewhere"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test("discovery returns only usable linked worktrees inside the host root", async () => {
  const found = await discoverWorktrees({ parent: { id: "p1", name: "proj" }, parentAbs: main, hostRoot: root, git });
  assert.deepEqual(found.map((entry) => entry.relativePath).sort(), [
    ".wt-proj-al", ".wt-proj-al-TASK-10", ".wt-proj-al-TASK-11", ".wt-proj-al-TASK-8",
  ]);
  const entry = found.find((entry) => entry.relativePath === ".wt-proj-al")!;
  assert.equal(entry.id, worktreeId("p1", path.join(root, ".wt-proj-al")));
  assert.equal(entry.parentId, "p1");
  assert.equal(entry.branch, "al/TASK-7-wt");
  assert.equal(entry.owner, "al");
  assert.equal(entry.task, "TASK-7");
  assert.equal(entry.name, "proj · al");
});

test("discovery attributes task paths without changing IDs or filtering unowned usable trees", async () => {
  const options = { parent: { id: "p1", name: "proj" }, parentAbs: main, hostRoot: root, git };
  const first = await discoverWorktrees(options);
  const attached = first.find((entry) => entry.relativePath === ".wt-proj-al-TASK-8")!;
  assert.deepEqual([attached.owner, attached.task, attached.branch], ["al", "TASK-8", "al/TASK-8-second"]);
  const detached = first.find((entry) => entry.relativePath === ".wt-proj-al-TASK-10")!;
  assert.deepEqual([detached.owner, detached.task, detached.branch], ["al", "TASK-10", null]);
  const mismatch = first.find((entry) => entry.relativePath === ".wt-proj-al-TASK-11")!;
  assert.deepEqual([mismatch.owner, mismatch.task], [null, null]);
  assert.equal(mismatch.branch, "byte/TASK-11-mismatch");
  assert.equal(detached.id, worktreeId("p1", path.join(root, ".wt-proj-al-TASK-10")));
  const again = await discoverWorktrees(options);
  assert.deepEqual(again.map((entry) => entry.id).sort(), first.map((entry) => entry.id).sort());
  assert.equal(first.some((entry) => entry.relativePath.endsWith("TASK-12")), false);
});

test("discovery is off without a host root and honours explicit exclusions", async () => {
  assert.deepEqual(await discoverWorktrees({ parent: { id: "p1", name: "proj" }, parentAbs: main, hostRoot: null, git }), []);
  const excluded = await discoverWorktrees({
    parent: { id: "p1", name: "proj" }, parentAbs: main, hostRoot: root, git,
    excludeRealPaths: new Set([".wt-proj-al", ".wt-proj-al-TASK-8", ".wt-proj-al-TASK-10", ".wt-proj-al-TASK-11"].map((name) => path.join(root, name))),
  });
  assert.deepEqual(excluded, []);
});

test("ahead/behind is measured against a base ref, null when it doesn't resolve", async () => {
  const wt = path.join(root, ".wt-proj-al");
  await writeFile(path.join(wt, "b.txt"), "b\n");
  sh(wt, "add", "b.txt");
  sh(wt, "commit", "--quiet", "-m", "work");
  assert.deepEqual(await aheadBehind(wt, "main", git), { ahead: 1, behind: 0 });
  assert.equal(await aheadBehind(wt, "origin/missing", git), null);
  assert.equal(await aheadBehind(wt, null, git), null);
});
