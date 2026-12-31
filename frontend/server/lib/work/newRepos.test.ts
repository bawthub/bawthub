import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { NewRepos } from "./newRepos";

let root: string;
let source: string;
let tracked: Array<{ name: string; path: string }>;
let remembered: string | null;
let running: NewRepos[];
let shown: number;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=al", "-c", "user.email=al@example.test", ...args], { cwd, stdio: "pipe" });

const db = {
  trackedRepo: {
    findMany: async () => tracked,
    upsert: async ({ where, create }: { where: { path: string }; create: { name: string; path: string } }) => {
      if (!tracked.some((repo) => repo.path === where.path)) tracked.push(create);
    },
  },
  userPreference: {
    findUnique: async () => remembered === null ? null : { value: remembered },
    upsert: async ({ create }: { create: { value: string } }) => { remembered = create.value; },
  },
} as unknown as NonNullable<ConstructorParameters<typeof NewRepos>[0]["db"]>;

/** A server that has looked once. */
async function server(): Promise<NewRepos> {
  const repos = new NewRepos({ root, db, settleMs: 20, onAdded: () => { shown += 1; } });
  running.push(repos);
  await repos.check();
  return repos;
}

const paths = () => tracked.map((repo) => repo.path).sort();

async function until(check: () => boolean, what: string): Promise<void> {
  for (let tries = 0; tries < 100; tries += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`${what}; listed: ${paths().join(", ")}`);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 250));

async function project(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  await writeFile(path.join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "new-repos-"));
  source = await mkdtemp(path.join(os.tmpdir(), "new-repos-source-"));
  await project(source);
  tracked = [];
  remembered = null;
  running = [];
  shown = 0;
});

afterEach(async () => {
  for (const repos of running) repos.stop();
  await rm(root, { recursive: true, force: true });
  await rm(source, { recursive: true, force: true });
});

test("a downloaded project is listed by itself, and the page is told", async () => {
  await server();
  git(root, "clone", "-q", source, "notes-cli");
  await until(() => paths().includes("notes-cli"), "the clone was never listed");
  assert.deepEqual(tracked, [{ name: "notes-cli", path: "notes-cli" }]);
  await until(() => shown > 0, "the page was never told");
});

test("a project started from nothing, and one inside a plain folder, are listed", async () => {
  await server();
  await mkdir(path.join(root, "fresh"));
  await settle();
  git(path.join(root, "fresh"), "init", "-q");
  await settle();
  assert.deepEqual(paths(), [], "nothing to show before its first file");
  await writeFile(path.join(root, "fresh", "a.txt"), "a\n");
  git(path.join(root, "fresh"), "add", "a.txt");
  await until(() => paths().includes("fresh"), "the new project was never listed");

  await mkdir(path.join(root, "projects"));
  await settle();
  git(path.join(root, "projects"), "clone", "-q", source, "app");
  await until(() => paths().includes("projects/app"), "the nested clone was never listed");
});

test("bots' own copies, dot folders and repositories inside a repository are left out", async () => {
  await server();
  git(root, "clone", "-q", source, "app");
  git(path.join(root, "app"), "worktree", "add", "-q", "-b", "side", path.join(root, "app-side"));
  git(root, "clone", "-q", source, ".scratch");
  git(path.join(root, "app"), "clone", "-q", source, "vendored");
  await until(() => paths().includes("app"), "the clone was never listed");
  await settle();
  assert.deepEqual(paths(), ["app"]);
});

test("one the user took off the list stays off, also after a restart", async () => {
  const first = await server();
  git(root, "clone", "-q", source, "app");
  await until(() => paths().includes("app"), "the clone was never listed");
  await settle();
  tracked = [];
  await first.check();
  first.stop();
  await server();
  assert.deepEqual(paths(), []);

  await rm(path.join(root, "app"), { recursive: true });
  git(root, "clone", "-q", source, "other");
  await until(() => paths().includes("other"), "the second clone was never listed");
  await settle();
  git(root, "clone", "-q", source, "app");
  await until(() => paths().includes("app"), "downloading it again lists it again");
});

test("one created while the server was down is listed when it starts", async () => {
  await mkdir(path.join(root, "empty"));
  (await server()).stop();
  git(root, "clone", "-q", source, "app");
  await server();
  assert.deepEqual(paths(), ["app"]);
});

test("the first run leaves unlisted folders alone for someone who already uses Repos, and lists them for someone with none", async () => {
  await project(path.join(root, "mine"));
  await project(path.join(root, "old"));
  tracked = [{ name: "mine", path: "mine" }];
  (await server()).stop();
  assert.deepEqual(paths(), ["mine"]);

  tracked = [];
  remembered = null;
  await server();
  assert.deepEqual(paths(), ["mine", "old"]);
});

test("a workspace that comes back after being unavailable lists nothing again", async () => {
  await project(path.join(root, "app"));
  const repos = await server();
  tracked = [];
  const away = `${root}-away`;
  await rename(root, away);
  try {
    await mkdir(root);
    await repos.check();
  } finally {
    await rm(root, { recursive: true });
    await rename(away, root);
  }
  await repos.check();
  assert.deepEqual(paths(), []);
});

test("two servers on one database list it once and both tell their page", async () => {
  await server();
  await server();
  git(root, "clone", "-q", source, "app");
  await until(() => shown >= 2, "one page was never told");
  assert.deepEqual(paths(), ["app"]);
});
