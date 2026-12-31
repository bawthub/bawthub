import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, mock } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";

// TASK-5058: repositories in the folder a bot works in without computer access.
let top: string;
let mine: string;
let theirs: string;
let app: Hono<AppEnv>;
let repoGit: typeof import("../lib/repoGit");
const rows: Array<{ id: string; name: string; path: string; createdAt: Date }> = [];

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd, stdio: "pipe" });

async function project(dir: string, text: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  await writeFile(path.join(dir, "a.txt"), text);
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
}

const track = (id: string, repoPath: string) => rows.push({ id, name: path.basename(repoPath), path: repoPath, createdAt: new Date(0) });
const file = (id: string, name: string) => app.request(`/api/repos/${id}/file?file=${encodeURIComponent(name)}`);

before(async () => {
  top = await realpath(await mkdtemp(path.join(os.tmpdir(), "repos-bot-folders-")));
  process.env.REPOS_ROOT = path.join(top, "repos");
  process.env.BOT_FOLDERS_ROOT = path.join(top, "bots");
  await mkdir(process.env.REPOS_ROOT);
  mine = path.join(top, "bots", "ada", "sam");
  theirs = path.join(top, "bots", "bob", "kim");
  await project(path.join(mine, "app"), "mine\n");
  await project(path.join(theirs, "app"), "theirs\n");
  mock.module("../lib/prisma", { namedExports: { prisma: { trackedRepo: {
    findMany: async () => rows,
    findUnique: async ({ where }: { where: { id: string } }) => rows.find((row) => row.id === where.id) ?? null,
  } } } });
  track("mine", path.join(mine, "app"));
  repoGit = await import("../lib/repoGit");
  const { repoRoutes } = await import("./repos");
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { setRequestUser(c, { id: "operator", email: null, via: "proxy" }); await next(); });
  app.route("/", repoRoutes);
});

after(async () => { await rm(top, { recursive: true, force: true }); });

test("its folder, files and changes are read", async () => {
  assert.equal((await repoGit.repoAbsPath("mine"))?.abs, path.join(mine, "app"));
  const response = await file("mine", "a.txt");
  assert.equal(response.status, 200);
  assert.match(await response.text(), /mine/);
  await writeFile(path.join(mine, "app", "b.txt"), "b\n");
  assert.deepEqual((await repoGit.dirtyFiles(path.join(mine, "app")))?.map((entry) => entry.path), ["b.txt"]);
  await rm(path.join(mine, "app", "b.txt"));
});

test("a repository can't lead into another bot's folder or out of the bots' folders", async () => {
  await symlink(path.join(theirs, "app"), path.join(mine, "link"));
  track("link", path.join(mine, "link"));
  assert.equal(await repoGit.repoAbsPath("link"), null);
  track("dots", `${mine}/../../../repos/x`);
  assert.equal(await repoGit.repoAbsPath("dots"), null);

  await mkdir(path.join(mine, "pointer"));
  await writeFile(path.join(mine, "pointer", ".git"), `gitdir: ${path.join(theirs, "app", ".git")}\n`);
  track("pointer", path.join(mine, "pointer"));
  assert.equal(await repoGit.repoAbsPath("pointer"), null);
});

test("its own config can't point Git at other files", async () => {
  const secrets = path.join(top, "secrets");
  await mkdir(secrets);
  await writeFile(path.join(secrets, "a.txt"), "the key\n");
  await project(path.join(mine, "sly"), "plain\n");
  git(path.join(mine, "sly"), "config", "core.worktree", secrets);
  track("sly", path.join(mine, "sly"));
  const found = await repoGit.repoAbsPath("sly");
  assert.ok(found);
  assert.deepEqual(await repoGit.dirtyFiles(found.abs), []);
  assert.doesNotMatch((await repoGit.runTreeGit(found.abs, ["diff"])).stdout, /the key/);
});

test("only checkouts in the same bot's folder are shown under it", async () => {
  const repo = path.join(mine, "app");
  git(repo, "worktree", "add", "-q", "-b", "side", path.join(mine, "app-side"));
  git(repo, "worktree", "add", "-q", "-b", "away", path.join(theirs, "app-away"));
  const found = await repoGit.repoAbsPath("mine");
  const names = (await repoGit.repoWorktrees(found!.repo, found!.abs)).map((tree) => tree.abs);
  assert.deepEqual(names, [path.join(mine, "app-side")]);
});

test("browsing and adding by hand stay in the shared folder", async () => {
  assert.equal(repoGit.resolveRepoPath(path.join(mine, "app"))?.startsWith(process.env.REPOS_ROOT!), true);
  const added = await app.request("/api/repos", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "x", path: path.join(theirs, "app") }) });
  assert.equal(added.status, 400);
  await rename(path.join(mine, "app"), path.join(mine, "gone"));
  assert.equal(await repoGit.repoAbsPath("mine"), null);
});
