import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, mock } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser, setSignInStatus } from "../lib/identity/requestUser";
import type { RepoWorkFrame } from "../../src/lib/repoWorkspace";

// TASK-1837: linked worktrees of tracked repos are listed, read-only, under their parent.
let root: string;
let app: Hono<AppEnv>;
let repoWork: typeof import("../lib/work/service").repoWork;
const oldRoot = process.env.REPOS_ROOT;
const oldTmp = process.env.TMPDIR;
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
  process.env.TMPDIR = root; // the saved copy
  process.env.REPOS_HOST_ROOT = root;
  mock.module("../lib/prisma", { namedExports: { prisma: {
    trackedRepo: {
      findMany: async () => [repo],
      findUnique: async ({ where }: { where: { id: string } }) => (where.id === repo.id ? repo : null),
    },
    agentTask: { findMany: async () => [] },
  } } });
  mock.method(globalThis, "fetch", async () => new Response("down", { status: 503 }));
  mock.module("../lib/llmUrl", { namedExports: { resolveLlmUrl: async () => "http://worktrees.test" } });
  mock.module("../lib/taskConversationStore", { namedExports: {
    resolveTaskAssociationsBatch: async () => ({ byTurnId: {}, byTriggerMessageId: {} }),
  } });
  const { repoRoutes } = await import("./repos");
  const { repoWorkspaceRoutes } = await import("./repos-workspace");
  ({ repoWork } = await import("../lib/work/service"));
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { setRequestUser(c, { id: "operator", email: null, via: "proxy" }); await next(); });
  app.route("/", repoWorkspaceRoutes);
  app.route("/", repoRoutes);
});

after(async () => {
  repoWork?.().stop();
  if (oldTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = oldTmp;
  if (oldRoot === undefined) delete process.env.REPOS_ROOT; else process.env.REPOS_ROOT = oldRoot;
  if (oldHostRoot === undefined) delete process.env.REPOS_HOST_ROOT; else process.env.REPOS_HOST_ROOT = oldHostRoot;
  await rm(root, { recursive: true, force: true });
  mock.restoreAll();
});

async function listCopies() {
  assert.equal((await app.request("/api/repos/work/refresh", { method: "POST" })).status, 200);
  const response = await app.request("/api/repos/work");
  assert.equal(response.status, 200);
  return ((await response.json()) as RepoWorkFrame).trees;
}

test("every copy is listed with its repository, branch and changes", async () => {
  const [parent, ...copies] = await listCopies();
  assert.deepEqual([parent.repo.id, parent.kind, parent.files.length], [repo.id, "repo", 0]);
  assert.ok(copies.every((copy) => copy.kind === "worktree" && copy.parentId === repo.id));
  const wt = copies.find((entry) => entry.repo.path === ".wt-proj-al")!;
  assert.equal(wt.branch, "al/TASK-9-thing");
  assert.equal(wt.owner, null, "a folder name is not an owner");
  assert.deepEqual(wt.files.map((file) => [file.path, file.readOnly]), [["dirty.txt", true]]);
});

test("a detached copy keeps one id, and that id opens it", async () => {
  const first = (await listCopies()).find((entry) => entry.repo.path === ".wt-proj-al-TASK-10")!;
  const second = (await listCopies()).find((entry) => entry.repo.path === first.repo.path)!;
  assert.equal(first.repo.id, second.repo.id);
  assert.equal((await app.request(`/api/repos/${first.repo.id}/status`)).status, 200);
});

test("status and diff resolve a worktree id; an unknown worktree id is 404", async () => {
  const wt = (await listCopies()).find((entry) => entry.repo.path === ".wt-proj-al")!.repo;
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

test("someone who isn't an admin sees a copy's tracked files, not its loose ones", async () => {
  const wt = (await listCopies()).find((entry) => entry.repo.path === ".wt-proj-al")!.repo;
  const member = new Hono<AppEnv>();
  member.use("*", async (c, next) => {
    setSignInStatus(c, "user");
    setRequestUser(c, { id: "alice", email: null, via: "session", role: "user" });
    await next();
  });
  member.route("/", (await import("./repos")).repoRoutes);
  // The bot that made this copy sees the folder at a path this server doesn't have.
  const pointer = path.join(root, ".wt-proj-al", ".git");
  const original = await readFile(pointer, "utf8");
  await writeFile(pointer, original.replace(root, "/somewhere/else"));
  try {
    for (const read of ["file?file=b.txt", "diff?file=b.txt"]) {
      assert.notEqual((await member.request(`/api/repos/${wt.id}/${read}`)).status, 403, read);
    }
    assert.equal((await member.request("/api/repos/files/content?path=.wt-proj-al/b.txt")).status, 200);
    for (const read of [`${wt.id}/file?file=dirty.txt`, `${wt.id}/diff?file=dirty.txt`, "files/content?path=.wt-proj-al/dirty.txt"]) {
      const refused = await member.request(`/api/repos/${read}`);
      assert.equal(refused.status, 403, read);
      assert.doesNotMatch(await refused.text(), /dirty\\n/);
    }
  } finally {
    await writeFile(pointer, original);
  }
});

test("the stream opens with everything", async () => {
  await listCopies();
  const abort = new AbortController();
  const response = await app.request("/api/repos/workspace/events", { signal: abort.signal });
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  let text = "";
  const decoder = new TextDecoder();
  for await (const chunk of response.body!) {
    text += decoder.decode(chunk as Uint8Array);
    if (/event: work\n.*\n\n/.test(text)) break;
  }
  abort.abort();
  const frame = JSON.parse(/event: work\ndata: (.*)\n\n/.exec(text)![1]) as RepoWorkFrame;
  assert.equal(frame.trees.length, 3);
  assert.equal(frame.repos[0].copies, 2);
});

test("another person's page is refused", async () => {
  assert.equal((await app.request("/api/repos/work?user=someone")).status, 403);
});
