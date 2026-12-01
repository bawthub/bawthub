import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, mock } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";

// TASK-1837: linked worktrees of tracked repos are listed, read-only, under their parent.
let root: string;
let app: Hono<AppEnv>;
const oldRoot = process.env.REPOS_ROOT;
const oldHostRoot = process.env.REPOS_HOST_ROOT;
const repo = { id: "parent1", name: "proj", path: "proj", createdAt: new Date("2026-01-01T00:00:00Z") };

function git(cwd: string, ...args: string[]) {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd, stdio: "pipe" });
}

before(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), "repos-worktrees-route-")));
  const main = path.join(root, "proj");
  execFileSync("git", ["init", "--quiet", "-b", "main", main]);
  await writeFile(path.join(main, "a.txt"), "a\n");
  git(main, "add", "a.txt");
  git(main, "commit", "--quiet", "-m", "init");
  const wt = path.join(root, ".wt-proj-al");
  git(main, "worktree", "add", "--quiet", "-b", "al/TASK-9-thing", wt);
  await writeFile(path.join(wt, "b.txt"), "b\n");
  git(wt, "add", "b.txt");
  git(wt, "commit", "--quiet", "-m", "work");
  await writeFile(path.join(wt, "dirty.txt"), "dirty\n");
  git(main, "worktree", "add", "--quiet", "--detach", path.join(root, ".wt-proj-al-TASK-10"));
  process.env.REPOS_ROOT = root;
  process.env.REPOS_HOST_ROOT = root;
  mock.module("../lib/prisma", { namedExports: { prisma: {
    trackedRepo: {
      findMany: async () => [repo],
      findUnique: async ({ where }: { where: { id: string } }) => (where.id === repo.id ? repo : null),
    },
  } } });
  mock.module("../lib/llmUrl", { namedExports: { resolveLlmUrl: async () => "http://worktrees.test" } });
  mock.module("../lib/taskConversationStore", { namedExports: {
    resolveTaskAssociationsBatch: async () => ({ byTurnId: {}, byTriggerMessageId: {} }),
  } });
  const { repoRoutes } = await import("./repos");
  const { repoWorkspaceRoutes } = await import("./repos-workspace");
  app = new Hono<AppEnv>();
  app.route("/", repoWorkspaceRoutes);
  app.route("/", repoRoutes);
});

after(async () => {
  if (oldRoot === undefined) delete process.env.REPOS_ROOT; else process.env.REPOS_ROOT = oldRoot;
  if (oldHostRoot === undefined) delete process.env.REPOS_HOST_ROOT; else process.env.REPOS_HOST_ROOT = oldHostRoot;
  await rm(root, { recursive: true, force: true });
  mock.restoreAll();
});

type ListedRepo = {
  id: string; kind: string; parentId?: string; owner?: string | null; task?: string | null; path: string;
  summary: { branch?: string; changed?: number; ahead?: number; upstream?: string | null; error?: string };
};

async function listRepos(): Promise<ListedRepo[]> {
  const response = await app.request("/api/repos");
  assert.equal(response.status, 200);
  return ((await response.json()) as { repos: ListedRepo[] }).repos;
}

test("GET /api/repos lists the worktree right after its parent with owner, task, branch and changes", async () => {
  const repos = await listRepos();
  assert.deepEqual(repos.map((entry) => entry.kind), ["repo", "worktree", "worktree"]);
  const parent = repos[0];
  const wt = repos.find((entry) => entry.path === ".wt-proj-al")!;
  assert.equal(parent.id, repo.id);
  assert.equal(wt.parentId, repo.id);
  assert.equal(wt.owner, "al");
  assert.equal(wt.task, "TASK-9");
  assert.equal(wt.path, ".wt-proj-al");
  assert.equal(wt.summary.branch, "al/TASK-9-thing");
  assert.equal(wt.summary.changed, 1);
});

test("auto-discovered detached task paths retain owner/task and stable IDs", async () => {
  const first = (await listRepos()).find((entry) => entry.path === ".wt-proj-al-TASK-10")!;
  assert.deepEqual([first.owner, first.task, first.parentId], ["al", "TASK-10", repo.id]);
  const second = (await listRepos()).find((entry) => entry.path === first.path)!;
  assert.equal(first.id, second.id);
  assert.equal((await app.request(`/api/repos/${first.id}/status`)).status, 200);
});

test("status and diff resolve a worktree id; an unknown worktree id is 404", async () => {
  const wt = (await listRepos()).find((entry) => entry.path === ".wt-proj-al")!;
  const status = await app.request(`/api/repos/${wt.id}/status`);
  assert.equal(status.status, 200);
  const body = (await status.json()) as { branch: string; files: Array<{ path: string }> };
  assert.equal(body.branch, "al/TASK-9-thing");
  assert.deepEqual(body.files.map((file) => file.path), ["dirty.txt"]);
  const diff = await app.request(`/api/repos/${wt.id}/diff?file=dirty.txt`);
  assert.equal(diff.status, 200);
  const missing = await app.request(`/api/repos/wt-${repo.id}-0000000000000000/status`);
  assert.equal(missing.status, 404);
});

test("workspace status nests the worktree under its parent and marks its files read-only", async () => {
  const response = await app.request("/api/repos/workspace/status");
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    repos: Array<{ kind: string; parentId: string | null; owner: string | null; ahead: number; files: Array<{ path: string; readOnly: boolean }> }>;
  };
  assert.deepEqual(body.repos.map((entry) => entry.kind), ["repo", "worktree", "worktree"]);
  const parent = body.repos[0];
  const wt = body.repos.find((entry) => entry.files.some((file) => file.path === "dirty.txt"))!;
  assert.deepEqual(parent.files, []);
  assert.equal(wt.parentId, repo.id);
  assert.equal(wt.owner, "al");
  assert.deepEqual(wt.files.map((file) => [file.path, file.readOnly]), [["dirty.txt", true]]);
});
