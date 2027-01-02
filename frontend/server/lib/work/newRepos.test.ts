import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { NewRepos } from "./newRepos";

let root: string;
let botRoot: string;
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
    updateMany: async ({ where, data }: { where: { path: string }; data: { path: string } }) => {
      const rows = tracked.filter((repo) => repo.path === where.path);
      for (const row of rows) row.path = data.path;
      return { count: rows.length };
    },
  },
  userPreference: {
    findUnique: async () => remembered === null ? null : { value: remembered },
    upsert: async ({ create }: { create: { value: string } }) => { remembered = create.value; },
  },
} as unknown as NonNullable<ConstructorParameters<typeof NewRepos>[0]["db"]>;

/** A server that has looked once. */
async function server(): Promise<NewRepos> {
  const repos = new NewRepos({ root, botRoot, db, settleMs: 20, onAdded: () => { shown += 1; } });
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
  botRoot = await mkdtemp(path.join(os.tmpdir(), "new-repos-bots-"));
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
  await rm(botRoot, { recursive: true, force: true });
  await rm(source,{ recursive: true, force: true });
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

test("a project a bot takes over without computer access is listed, also once its folder can be read", async () => {
  const closed = path.join(botRoot, "ada", "kim");
  await mkdir(closed, { recursive: true });
  git(closed, "clone", "-q", source, "app");
  await chmod(closed, 0);
  await server();
  const folder = path.join(botRoot, "ada", "sam");
  await mkdir(folder, { recursive: true });
  await settle();
  git(folder, "clone", "-q", source, "notes-cli");
  await until(() => paths().includes(path.join(folder, "notes-cli")), "the bot's clone was never listed");
  // Root reads the closed folder too, so there it is listed from the start.
  if (process.getuid?.() !== 0) assert.deepEqual(tracked, [{ name: "notes-cli", path: path.join(folder, "notes-cli") }]);

  await chmod(closed, 0o700);
  await until(() => paths().includes(path.join(closed, "app")), "opening the folder listed nothing");
});

test("a project carried on with computer access keeps its one place; another download gets its own", async () => {
  const folder = path.join(botRoot, "ada", "sam");
  await mkdir(folder, { recursive: true });
  git(folder, "clone", "-q", source, "app");
  tracked = [{ name: "mine", path: "mine" }];
  await server();
  assert.deepEqual(paths(), [path.join(folder, "app"), "mine"].sort());

  await new Promise((resolve) => setTimeout(resolve, 1_100));
  git(root, "clone", "-q", source, "other");
  await until(() => paths().includes("other"), "the second download was never listed");
  assert.ok(paths().includes(path.join(folder, "app")));

  await cp(path.join(folder, "app"), path.join(root, "app"), { recursive: true, preserveTimestamps: true });
  await until(() => paths().includes("app"), "the copy was never listed");
  await settle();
  assert.deepEqual(paths(), ["app", "mine", "other"]);
});

test("a copy still being made is not listed beside the project it came from", async () => {
  const from = path.join(botRoot, "ada", "sam", "app");
  await mkdir(path.dirname(from), { recursive: true });
  git(path.dirname(from), "clone", "-q", source, "app");
  await server();

  const to = path.join(root, "app");
  const logs = path.join(from, ".git", "logs");
  await cp(from, to, { recursive: true, preserveTimestamps: true, filter: (file) => !file.startsWith(logs) });
  await settle();
  assert.deepEqual(paths(), [from], "the log is not copied yet");
  await cp(logs, path.join(to, ".git", "logs"), { recursive: true, preserveTimestamps: true });
  await until(() => paths().includes("app"), "the finished copy was never listed");
  await settle();
  assert.deepEqual(paths(), ["app"]);
});

test("a copy is recognised under another name and with half its index", async () => {
  const from = path.join(botRoot, "ada", "sam", "app");
  await mkdir(path.dirname(from), { recursive: true });
  git(path.dirname(from), "clone", "-q", source, "app");
  await server();

  const index = await readFile(path.join(from, ".git", "index"));
  const to = path.join(root, "renamed");
  await mkdir(path.join(to, ".git"), { recursive: true });
  await writeFile(path.join(to, ".git", "index"), index.subarray(0, index.length / 2));
  await settle();
  assert.deepEqual(paths(), [from], "half the index is copied");
  await cp(from, to, { recursive: true, preserveTimestamps: true });
  await until(() => paths().includes("renamed"), "the finished copy was never listed");
  await settle();
  assert.deepEqual(paths(), ["renamed"]);
});

test("a new project with no commit is listed, also when a bot's project has its name and files", async () => {
  const from = path.join(botRoot, "ada", "sam", "app");
  await project(from);
  await server();

  const own = path.join(root, "app");
  await mkdir(own);
  git(own, "init", "-q", "-b", "main");
  await writeFile(path.join(own, "a.txt"), "a\n");
  git(own, "add", "a.txt");
  await assert.rejects(readFile(path.join(own, ".git", "logs", "HEAD")), "git keeps no log before the first commit");
  await until(() => paths().includes("app"), "the new project was never listed");
  await settle();
  assert.deepEqual(paths(), [from, "app"].sort());
});

test("a copied project that never had a commit is listed", async () => {
  const from = path.join(botRoot, "ada", "sam", "app");
  await mkdir(from, { recursive: true });
  git(from, "init", "-q", "-b", "main");
  await writeFile(path.join(from, "a.txt"), "a\n");
  git(from, "add", "a.txt");
  await server();
  await cp(from, path.join(root, "app"), { recursive: true, preserveTimestamps: true });
  await until(() => paths().includes("app"), "the copy was never listed");
});

test("an index or log that is a link, a pipe or too short to tell is not read as a copy, and holds nothing up", async () => {
  const from = path.join(botRoot, "ada", "sam", "app");
  await mkdir(path.dirname(from), { recursive: true });
  git(path.dirname(from), "clone", "-q", source, "app");
  await server();

  const index = path.join(from, ".git", "index");
  const make = async (name: string, fill: (gitDir: string) => unknown) => {
    const dir = path.join(root, name, ".git");
    await mkdir(dir, { recursive: true });
    await fill(dir);
  };
  await make("linked-index", (dir) => symlink(index, path.join(dir, "index")));
  await make("piped-index", (dir) => execFileSync("mkfifo", [path.join(dir, "index")]));
  await make("empty-index", (dir) => writeFile(path.join(dir, "index"), ""));
  await make("short-index", async (dir) => writeFile(path.join(dir, "index"), (await readFile(index)).subarray(0, 20)));
  // Its log leads to the bot's project, which must not give up its place for it.
  await make("linked-logs", async (dir) => {
    await symlink(path.join(from, ".git", "logs"), path.join(dir, "logs"));
    await writeFile(path.join(dir, "index"), "");
  });
  await project(path.join(root, "plain"));
  const all = [from, "empty-index", "linked-index", "linked-logs", "piped-index", "plain", "short-index"].sort();
  await until(() => paths().length === all.length, "something was held up");
  await settle();
  assert.deepEqual(paths(), all);
});

test("projects with no files yet, or an index made without looking at them, are not taken for copies", async () => {
  const from = path.join(botRoot, "ada", "sam", "app");
  await project(from);
  git(from, "read-tree", "--empty");
  const made = path.join(botRoot, "ada", "sam", "made");
  await project(made);
  await rm(path.join(made, ".git", "index"));
  git(made, "read-tree", "HEAD");
  await server();
  for (const [name, original] of [["none", from], ["same", made]]) {
    await mkdir(path.join(root, name));
    git(path.join(root, name), "init", "-q");
    await cp(path.join(original, ".git", "index"), path.join(root, name, ".git", "index"));
  }
  await until(() => paths().includes("none") && paths().includes("same"), "a new project was never listed");
});

test("a copy of a project with a very large index is recognised by its start", async () => {
  const from = path.join(botRoot, "ada", "sam", "app");
  await project(from);
  await Promise.all(Array.from({ length: 1_500 }, (_, n) => writeFile(path.join(from, `file-${n}.txt`), "")));
  git(from, "add", ".");
  const index = await readFile(path.join(from, ".git", "index"));
  assert.ok(index.length > 64 * 1024);
  await server();
  const to = path.join(root, "app");
  await mkdir(path.join(to, ".git"), { recursive: true });
  await writeFile(path.join(to, ".git", "index"), index.subarray(0, 80_000));
  await settle();
  assert.deepEqual(paths(), [from]);
  await cp(from, to, { recursive: true, preserveTimestamps: true });
  await until(() => paths().includes("app"), "the finished copy was never listed");
  await settle();
  assert.deepEqual(paths(), ["app"]);
});

test("when two bots' folders hold the same project, neither loses its place to a copy", async () => {
  const first = path.join(botRoot, "ada", "sam", "app");
  const second = path.join(botRoot, "bob", "sam", "app");
  await mkdir(path.dirname(first), { recursive: true });
  await mkdir(path.dirname(second), { recursive: true });
  git(path.dirname(first), "clone", "-q", source, "app");
  await cp(first, second, { recursive: true, preserveTimestamps: true });
  await server();
  await cp(second, path.join(root, "app"), { recursive: true, preserveTimestamps: true });
  await until(() => paths().includes("app"), "the copy was never listed");
  await settle();
  assert.deepEqual(paths(), [first, second, "app"].sort());
});

test("bots' folders that are away for a while are not listed again", async () => {
  const folder = path.join(botRoot, "ada", "sam");
  await mkdir(folder, { recursive: true });
  git(folder, "clone", "-q", source, "app");
  const repos = await server();
  tracked = [];
  await rename(botRoot, `${botRoot}-away`);
  await repos.check();
  await rename(`${botRoot}-away`, botRoot);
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
