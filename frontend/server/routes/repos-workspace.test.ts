import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, mock } from "node:test";

let root: string;
let repoPath: string;
let loadRepoDiff: typeof import("../lib/repoGit").loadRepoDiff;
let UnsupportedRepoDiffError: typeof import("../lib/repoGit").UnsupportedRepoDiffError;
let toHostPath: typeof import("../lib/repoGit").toHostPath;
const oldRoot = process.env.REPOS_ROOT;
const oldHostRoot = process.env.REPOS_HOST_ROOT;
const repo = { id: "fixture", name: "fixture", path: "fixture" };

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "workspace-provenance-"));
  repoPath = path.join(root, "fixture");
  await mkdir(repoPath);
  execFileSync("git", ["init", "--quiet", repoPath]);
  await writeFile(path.join(repoPath, "normal.txt"), "ordinary dirty file\n");
  await writeFile(path.join(root, "outside.txt"), "must never be read\n");
  await symlink(path.join(root, "outside.txt"), path.join(repoPath, "external-link"));
  await symlink("normal.txt", path.join(repoPath, "internal-link"));
  process.env.REPOS_ROOT = root;
  process.env.REPOS_HOST_ROOT = root;
  mock.module("../lib/prisma", { namedExports: { prisma: {
    trackedRepo: { findMany: async () => [repo], findUnique: async () => repo },
  } } });
  ({ loadRepoDiff, UnsupportedRepoDiffError, toHostPath } = await import("../lib/repoGit"));
});

after(async () => {
  if (oldRoot === undefined) delete process.env.REPOS_ROOT; else process.env.REPOS_ROOT = oldRoot;
  if (oldHostRoot === undefined) delete process.env.REPOS_HOST_ROOT; else process.env.REPOS_HOST_ROOT = oldHostRoot;
  await rm(root, { recursive: true, force: true });
  mock.restoreAll();
});

test("direct diffs still reject both internal and external symlinks", async () => {
  for (const file of ["internal-link", "external-link"]) {
    await assert.rejects(loadRepoDiff(repoPath, file, false), UnsupportedRepoDiffError);
  }
});

test("a modified tracked file larger than the git read buffer reports truncated, not all-new (TASK-2210)", async () => {
  const big = path.join(root, "big-repo");
  await mkdir(big);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: big });
  git("init", "--quiet");
  await writeFile(path.join(big, "huge.txt"), "x".repeat(9 * 1024 * 1024));
  git("add", "huge.txt");
  git("commit", "--quiet", "-m", "huge");
  await writeFile(path.join(big, "huge.txt"), "small now\n");
  const diff = await loadRepoDiff(big, "huge.txt", false);
  assert.equal(diff.truncated, true);
  assert.equal(diff.oldText, "x".repeat(1_000_000), "keeps the first 1 MB of the old side");
  assert.equal(diff.newText, "small now\n");
  assert.equal(diff.unchanged, false);
  await rm(big, { recursive: true, force: true });
});

test("a staged edit to a file over 1 MB on both sides is truncated, never 'unchanged' (TASK-2210)", async () => {
  const big = path.join(root, "staged-big-repo");
  await mkdir(big);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: big });
  git("init", "--quiet");
  const body = "y".repeat(1_100_000);
  await writeFile(path.join(big, "big.txt"), `before\n${body}`);
  git("add", "big.txt");
  git("commit", "--quiet", "-m", "big");
  await writeFile(path.join(big, "big.txt"), `after\n${body}`);
  git("add", "big.txt");
  const diff = await loadRepoDiff(big, "big.txt", true);
  assert.equal(diff.truncated, true);
  assert.equal(diff.unchanged, false);
  assert.ok(diff.oldText.startsWith("before\n"));
  assert.ok(diff.newText.startsWith("after\n"));
  // Identical 1 MB prefixes with a difference past the cut must not read as unchanged either.
  await writeFile(path.join(big, "big.txt"), `before\n${body}tail\n`);
  git("add", "big.txt");
  const tailOnly = await loadRepoDiff(big, "big.txt", true);
  assert.equal(tailOnly.oldText, tailOnly.newText);
  assert.equal(tailOnly.truncated, true);
  assert.equal(tailOnly.unchanged, false);
  await rm(big, { recursive: true, force: true });
});

test("host paths come only from REPOS_HOST_ROOT, never a Docker lookup (TASK-1169 S2c)", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => { throw new Error("must not fetch"); });
  try {
    process.env.REPOS_HOST_ROOT = "/host/repos";
    assert.equal(await toHostPath(repoPath), "/host/repos/fixture");
    assert.equal(await toHostPath(root), "/host/repos");
    assert.equal(await toHostPath(path.join(root, "..", "elsewhere")), null);
    for (const unset of [undefined, "", "  "]) {
      if (unset === undefined) delete process.env.REPOS_HOST_ROOT; else process.env.REPOS_HOST_ROOT = unset;
      assert.equal(await toHostPath(repoPath), null);
    }
  } finally {
    process.env.REPOS_HOST_ROOT = root;
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});
