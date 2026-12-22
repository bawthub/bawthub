import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { readRepoCommits } from "./commits";

async function repo(t: TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "repo-commits-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=al", "-c", "user.email=al@example.test", ...args], { cwd: dir, encoding: "utf8" }).trim();
  const commit = async (file: string, body: string | Buffer, ...args: string[]) => {
    await writeFile(path.join(dir, file), body);
    git("add", file);
    git("commit", "-q", ...args);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  await commit("a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n", "-m", "init");
  const read = (failOver = Infinity) => readRepoCommits(async (cwd, args) => {
    if (args[0] === "show" && args.filter((arg) => /^[0-9a-f]{40}$/.test(arg)).length > failOver) return { stdout: "", code: 1 };
    try { return { stdout: execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }), code: 0 }; } catch { return { stdout: "", code: 1 }; }
  }, dir, []);
  const open = async (failOver?: number) => (await read(failOver)).open.flatMap((group) => group.commits.map((item) => item.hash)).sort();
  return { git, commit, open };
}

test("a cherry-picked commit has landed, even where its surroundings moved", async (t) => {
  const { git, commit, open } = await repo(t);
  git("switch", "-q", "-c", "work");
  await commit("a.txt", "1\n2\n3\n4\n5\n6\n7\n8\nnew\n", "-m", "TASK-1: add a line");
  await commit("logo.bin", Buffer.from([0, 1, 2]), "-m", "TASK-1: logo");
  git("switch", "-q", "main");
  await commit("a.txt", "0\n1\n2\n3\n4\n5\n6\n7\n8\n", "-m", "other");
  git("cherry-pick", "work~1", "work");
  await commit("a.txt", "rewritten since\n", "-m", "later");
  assert.deepEqual(await open(1), [], "also when only one commit can be read at a time");
});

test("a commit amended after it landed is still waiting", async (t) => {
  const { git, commit, open } = await repo(t);
  git("switch", "-q", "-c", "work");
  await commit("b.txt", "first\n", "-m", "TASK-1: b");
  git("switch", "-q", "main");
  git("merge", "-q", "--ff-only", "work");
  git("switch", "-q", "work");
  const text = await commit("b.txt", "second\n", "--amend", "--no-edit");
  assert.deepEqual(await open(), [text]);
});

test("a binary file amended after it landed is still waiting", async (t) => {
  const { git, commit, open } = await repo(t);
  git("switch", "-q", "-c", "work");
  await commit("logo.bin", Buffer.from([0, 1, 2]), "-m", "TASK-1: logo");
  git("switch", "-q", "main");
  git("merge", "-q", "--ff-only", "work");
  git("switch", "-q", "work");
  const amended = await commit("logo.bin", Buffer.from([0, 1, 3]), "--amend", "--no-edit");
  assert.deepEqual(await open(), [amended]);
});

test("two branches count one commit once, and different versions of it separately", async (t) => {
  const { git, commit, open } = await repo(t);
  git("switch", "-q", "-c", "one");
  await commit("c.txt", "same\n", "-m", "TASK-1: c");
  const first = git("rev-parse", "HEAD");
  git("switch", "-q", "-c", "two", "main");
  await commit("z.txt", "z\n", "-m", "TASK-2: z");
  const z = git("rev-parse", "HEAD");
  git("cherry-pick", first);
  assert.equal((await open()).length, 2);
  const changed = await commit("c.txt", "changed\n", "--amend", "--no-edit");
  assert.deepEqual(await open(), [first, z, changed].sort());
});

test("a commit that cannot be compared stays listed", async (t) => {
  const { git, commit, open } = await repo(t);
  git("switch", "-q", "-c", "work");
  const waiting = await commit("a.txt", "1\n", "-m", "TASK-1: trim");
  git("switch", "-q", "main");
  await commit("d.txt", "d\n", "-m", "other");
  git("cherry-pick", waiting);
  await commit("a.txt", "later\n", "-m", "later");
  assert.deepEqual(await open(0), [waiting]);
});
