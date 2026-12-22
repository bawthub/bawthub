import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import {
  clearTaskCommitCache,
  commitTaskRef,
  loadCommitSet,
  loadTaskCommitFileContent,
  loadTaskCommits,
  parseNumstat,
  parseTaskRef,
  subjectIsTask,
} from "./taskCommits";

let repo: string;
let remote: string;
const hashes: Record<string, string> = {};

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" },
  }).trim();
}

async function commit(label: string, message: string, edits: Record<string, string | null>, renames: Array<[string, string]> = []) {
  for (const [from, to] of renames) git(repo, "mv", from, to);
  for (const [file, body] of Object.entries(edits)) {
    if (body === null) git(repo, "rm", "-q", file);
    else {
      await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
      await writeFile(path.join(repo, file), body);
      git(repo, "add", file);
    }
  }
  git(repo, "commit", "-q", "-m", message);
  hashes[label] = git(repo, "rev-parse", "HEAD");
}

before(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "task-commits-"));
  repo = path.join(root, "repo");
  remote = path.join(root, "remote.git");
  git(root, "init", "-q", "--bare", remote);
  git(root, "init", "-q", "-b", "main", repo);
  git(repo, "remote", "add", "origin", remote);
  await commit("base", "TASK-1 chore: base", {
    "keep.ts": "one\ntwo\nthree\n",
    "rename-me.ts": "alpha\nbeta\ngamma\ndelta\n",
    "gone.ts": "bye\n",
    "shared.ts": "a\nb\nc\n",
  });
  await commit("first", "TASK-1556 feat: first", { "keep.ts": "one\nTWO\nthree\n", "shared.ts": "a\nB\nc\n" });
  await commit("prefix", "TASK-155 fix: different task with a shared prefix", { "prefix.ts": "x\n" });
  await commit("body", "TASK-200 docs: other task\n\nTASK-1556 is mentioned only in the body.", { "body.ts": "y\n" });
  await commit("foreign", "TASK-300 fix: touches shared between task commits", { "shared.ts": "a\nB\nC\n" });
  git(repo, "push", "-q", "origin", "main");
  await commit("second", "TASK-1556 refactor: rename, delete, add", {
    "gone.ts": null,
    "new.ts": "fresh\n",
    "shared.ts": "A\nB\nC\n",
  }, [["rename-me.ts", "renamed.ts"]]);
  // A parked branch at HEAD must not be what the lookup reads.
  git(repo, "checkout", "-q", "-b", "parked");
  await commit("parked", "TASK-1556 wip: parked branch only", { "parked.ts": "p\n" });
  git(repo, "checkout", "-q", "main");
});

after(async () => {
  await rm(path.dirname(repo), { recursive: true, force: true });
});

beforeEach(() => clearTaskCommitCache());

test("parseTaskRef accepts only TASK-<digits>", () => {
  assert.equal(parseTaskRef(" TASK-1556 "), "TASK-1556");
  for (const bad of ["task-1556", "TASK-", "TASK-1556|x", "TASK-1.*", "--all", "TASK-1556x", "TASK-1556\n--x", null]) {
    assert.equal(parseTaskRef(bad), null, String(bad));
  }
});

test("subjectIsTask needs the exact reference at the start of the subject", () => {
  assert.equal(subjectIsTask("TASK-1556 feat: x", "TASK-1556"), true);
  assert.equal(subjectIsTask("TASK-1556: x", "TASK-1556"), true);
  assert.equal(subjectIsTask("TASK-15560 feat: x", "TASK-1556"), false);
  assert.equal(subjectIsTask("TASK-1556 feat", "TASK-155"), false);
  assert.equal(subjectIsTask("fix TASK-1556", "TASK-1556"), false);
});

test("loadTaskCommits keeps only subject matches on the canonical branch", async () => {
  const result = await loadTaskCommits(repo, "TASK-1556");
  assert.ok(result);
  assert.equal(result.branch, "main");
  assert.deepEqual(result.commits.map((c) => c.hash), [hashes.second, hashes.first]);
  assert.deepEqual(result.commits.map((c) => c.pushed), [false, true]);
  const paths = result.files.map((f) => f.path);
  assert.deepEqual(paths, ["gone.ts", "keep.ts", "new.ts", "renamed.ts", "shared.ts"]);
  assert.ok(!paths.includes("body.ts"), "a body-only mention is excluded");
  assert.ok(!paths.includes("parked.ts"), "a parked branch at HEAD is not read");
});

test("TASK-155 does not match TASK-1556 commits", async () => {
  const result = await loadTaskCommits(repo, "TASK-155");
  assert.deepEqual(result?.commits.map((c) => c.hash), [hashes.prefix]);
});

test("rename and delete rows carry their kinds and old path", async () => {
  const result = await loadTaskCommits(repo, "TASK-1556");
  const byPath = new Map(result!.files.map((f) => [f.path, f]));
  assert.equal(byPath.get("renamed.ts")?.changeKind, "renamed");
  assert.equal(byPath.get("renamed.ts")?.oldPath, "rename-me.ts");
  assert.equal(byPath.get("gone.ts")?.changeKind, "deleted");
  assert.equal(byPath.get("new.ts")?.changeKind, "added");
  assert.equal(byPath.get("keep.ts")?.changeKind, "modified");

  const deleted = await loadTaskCommitFileContent(repo, byPath.get("gone.ts")!);
  assert.equal(deleted.oldText, "bye\n");
  assert.equal(deleted.newText, "");
  const renamed = await loadTaskCommitFileContent(repo, byPath.get("renamed.ts")!);
  assert.equal(renamed.oldText, "alpha\nbeta\ngamma\ndelta\n");
  assert.equal(renamed.newText, "alpha\nbeta\ngamma\ndelta\n");
  const added = await loadTaskCommitFileContent(repo, byPath.get("new.ts")!);
  assert.equal(added.oldText, "");
  assert.equal(added.newText, "fresh\n");
});

test("a file another commit touched between task commits is flagged; per-commit diffs isolate the task", async () => {
  const result = await loadTaskCommits(repo, "TASK-1556");
  const shared = result!.files.find((f) => f.path === "shared.ts")!;
  const keep = result!.files.find((f) => f.path === "keep.ts")!;
  assert.equal(shared.includesOtherCommits, true);
  assert.equal(keep.includesOtherCommits, false);
  const net = await loadTaskCommitFileContent(repo, shared);
  assert.deepEqual([net.oldText, net.newText], ["a\nb\nc\n", "A\nB\nC\n"]);
  const second = await loadTaskCommitFileContent(repo, shared, hashes.second);
  assert.deepEqual([second.oldText, second.newText], ["a\nB\nC\n", "A\nB\nC\n"]);
  await assert.rejects(loadTaskCommitFileContent(repo, shared, hashes.foreign));
});

test("rows carry net line counts; a single-commit row uses that commit's counts", async () => {
  const result = await loadTaskCommits(repo, "TASK-1556");
  const byPath = new Map(result!.files.map((f) => [f.path, f]));
  const counts = (path: string) => [byPath.get(path)?.additions, byPath.get(path)?.deletions];
  assert.deepEqual(counts("keep.ts"), [1, 1]);
  assert.deepEqual(counts("new.ts"), [1, 0]);
  assert.deepEqual(counts("gone.ts"), [0, 1]);
  assert.deepEqual(counts("renamed.ts"), [0, 0]);
  // Net span a→A, b→B, c→C includes the foreign commit's line; per-commit counts do not.
  assert.deepEqual(counts("shared.ts"), [3, 3]);
  assert.deepEqual(byPath.get("shared.ts")?.commits.map((c) => [c.additions, c.deletions]), [[1, 1], [1, 1]]);
});

test("parseNumstat reads renames and marks binary files as unknown", () => {
  const parsed = parseNumstat("2\t1\ta.ts\x00-\t-\timg.png\x000\t0\t\x00old.ts\x00new.ts\x00");
  assert.deepEqual(parsed.get("a.ts"), { additions: 2, deletions: 1 });
  assert.deepEqual(parsed.get("img.png"), { additions: null, deletions: null });
  assert.deepEqual(parsed.get("new.ts"), { additions: 0, deletions: 0 });
});

test("results are cached by branch tips and refresh when a tip moves", async () => {
  const first = await loadTaskCommits(repo, "TASK-1556");
  assert.equal(await loadTaskCommits(repo, "TASK-1556"), first);
  await commit("third", "TASK-1556 fix: later", { "keep.ts": "one\nTWO\nTHREE\n" });
  const refreshed = await loadTaskCommits(repo, "TASK-1556");
  assert.notEqual(refreshed, first);
  assert.equal(refreshed?.commits[0].hash, hashes.third);
});

test("the commit cap applies after subject filtering, so body-only mentions cannot crowd out a real commit", async () => {
  // One real TASK-42 commit, then more newer body-only mentions than the cap, all pushed.
  await commit("real42", "TASK-42 feat: the real one", { "real42.ts": "r\n" });
  for (let index = 0; index < 205; index += 1) {
    git(repo, "commit", "-q", "--allow-empty", "-m", `TASK-999 chore: noise ${index}\n\nTASK-42 mentioned in the body.`);
  }
  git(repo, "push", "-q", "origin", "main");
  const result = await loadTaskCommits(repo, "TASK-42");
  assert.deepEqual(result?.commits.map((c) => [c.hash, c.pushed]), [[hashes.real42, true]]);
  assert.equal(result?.truncated, false);
  assert.deepEqual(result?.files.map((f) => f.path), ["real42.ts"]);
});

test("commitTaskRef reads the subject's task and refuses non-hex input", async () => {
  assert.deepEqual((await commitTaskRef(repo, hashes.foreign))?.taskRef, "TASK-300");
  assert.equal(await commitTaskRef(repo, "--all"), null);
});

test("a task's own unmerged branch counts until its commit lands on the canonical branch (TASK-3602)", async () => {
  git(repo, "checkout", "-q", "-b", "bot/TASK-77-wip");
  await commit("branch77", "TASK-77 feat: waiting for integration", { "t77.ts": "w\n" });
  git(repo, "checkout", "-q", "main");
  git(repo, "branch", "-q", "bot/TASK-770-other");
  const pending = await loadTaskCommits(repo, "TASK-77");
  assert.deepEqual(pending?.commits.map((c) => [c.hash, c.pushed]), [[hashes.branch77, false]]);
  assert.deepEqual(pending?.files.map((f) => f.path), ["t77.ts"]);

  git(repo, "cherry-pick", hashes.branch77);
  const picked = git(repo, "rev-parse", "HEAD");
  const landed = await loadTaskCommits(repo, "TASK-77");
  assert.deepEqual(landed?.commits.map((c) => c.hash), [picked], "the branch copy is dropped once landed");
  git(repo, "reset", "-q", "--hard", "HEAD~1");
  git(repo, "branch", "-q", "-D", "bot/TASK-77-wip", "bot/TASK-770-other");
});

test("a set of commits shows one net change per file, or each commit's own when another came between (TASK-3722)", async () => {
  const set = await loadCommitSet(repo, [hashes.first]);
  assert.deepEqual(set.commits.map((commit) => commit.hash), [hashes.first]);
  assert.deepEqual(set.files.map((file) => [file.path, file.commits.length]), [["keep.ts", 1], ["shared.ts", 1]]);

  const apart = await loadCommitSet(repo, [hashes.first, hashes.base]);
  assert.equal(apart.files.filter((file) => file.path === "keep.ts").length, 1, "one after the other: net");
  const across = await loadCommitSet(repo, [hashes.foreign, hashes.base]);
  const shared = across.files.filter((file) => file.path === "shared.ts");
  assert.deepEqual(shared.map((file) => file.commits.map((change) => change.hash)), [[hashes.base], [hashes.foreign]]);
  const content = await loadTaskCommitFileContent(repo, shared[1]);
  assert.deepEqual([content.oldText, content.newText], ["a\nB\nc\n", "a\nB\nC\n"]);
  await assert.rejects(loadCommitSet(repo, ["--output=x"]));
});
