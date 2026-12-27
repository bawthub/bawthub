// TASK-4321: a commit on no branch or tag is an admin's to read.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, mock } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser, setSignInStatus } from "../lib/identity/requestUser";

let root: string;
let app: Hono<AppEnv>;
const hashes: Record<string, string> = {};

const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
  cwd: path.join(root, "project"), encoding: "utf8",
}).trim();

async function commit(label: string, file: string) {
  await writeFile(path.join(root, "project", file), `${label}\n`);
  git("add", file);
  git("commit", "-q", "-m", `TASK-7 ${label}`);
  hashes[label] = git("rev-parse", "HEAD");
}

before(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), "repo-commits-")));
  process.env.REPOS_ROOT = root;
  execFileSync("git", ["init", "-q", "-b", "main", path.join(root, "project")]);
  await commit("base", "base.txt");
  await commit("tagged", "tagged.txt");
  git("tag", "kept");
  git("reset", "-q", "--hard", hashes.base);
  await commit("unlisted", "secret.txt");
  git("reset", "-q", "--hard", hashes.base);
  await commit("listed", "listed.txt");

  const repo = { id: "project", name: "Project", path: "project" };
  mock.module("../lib/prisma", { namedExports: { prisma: {
    trackedRepo: { findUnique: async ({ where }: { where: { id: string } }) => where.id === repo.id ? repo : null, findMany: async () => [repo] },
    agentTask: { findUnique: async () => ({ createdAt: new Date() }) },
  } } });
  const { repoTaskCommitRoutes } = await import("./repos-task-commits");
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    const as = c.req.header("test-as");
    setSignInStatus(c, "user");
    setRequestUser(c, { id: "alice", email: null, via: as === "bot" ? "bot" : "session", role: as === "admin" ? "admin" : "user" });
    await next();
  });
  app.route("/", repoTaskCommitRoutes);
});
after(async () => { mock.reset(); await rm(root, { recursive: true, force: true }); });

const get = (as: string, route: string, query: Record<string, string>) =>
  app.request(`/api/repos/${route}?${new URLSearchParams(query)}`, { headers: { "test-as": as } });
const list = (as: string, ...commits: string[]) => get(as, "commits", { repo: "project", commits: commits.join(",") });
const diff = (as: string, hash: string, file: string) => get(as, "commits/diff", { repo: "project", commits: hash, file });

test("everyone reads commits on a branch or tag", async () => {
  for (const as of ["user", "admin", "bot"]) {
    assert.equal((await list(as, hashes.listed, hashes.tagged)).status, 200, as);
    assert.equal((await diff(as, hashes.tagged, "tagged.txt")).status, 200, as);
  }
});

test("a non-admin is refused an unlisted commit, alone, shortened or among listed ones", async () => {
  for (const set of [[hashes.unlisted], [hashes.unlisted.slice(0, 10)], [hashes.listed, hashes.unlisted]]) {
    const response = await list("user", ...set);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await response.text(), /secret\.txt/);
  }
  assert.equal((await diff("user", hashes.unlisted, "secret.txt")).status, 403);
});

test("a commit that doesn't exist gets a non-admin the same answer", async () => {
  const [unknown, unlisted] = await Promise.all([list("user", "0123456789abcdef"), list("user", hashes.unlisted)]);
  assert.deepEqual([unknown.status, await unknown.text()], [unlisted.status, await unlisted.text()]);
});

test("an admin and a bot still read an unlisted commit", async () => {
  for (const as of ["admin", "bot"]) {
    assert.match(await (await list(as, hashes.unlisted)).text(), /secret\.txt/, as);
    assert.match(await (await diff(as, hashes.unlisted, "secret.txt")).text(), /unlisted/, as);
  }
});

test("a task's page names an unlisted commit's task only for an admin or a bot", async () => {
  for (const [as, named] of [["user", false], ["admin", true], ["bot", true]] as const) {
    const item = `project:${hashes.unlisted}`;
    const response = await get(as, "task-commits", { task: "TASK-9", foreign: item });
    const { foreign } = await response.json() as { foreign: Record<string, unknown> };
    assert.equal(item in foreign, named, as);
  }
});
