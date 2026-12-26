import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, mock } from "node:test";
import type { WorkRow } from "../../../src/lib/repoWork";
import type { RepoWorkFrame } from "../../../src/lib/repoWorkspace";

// Real repositories and checkouts; only the database and the turn records are stand-ins.
let root: string;
let snapshot: string;
let service: import("./service").RepoWorkService;
let Service: typeof import("./service").RepoWorkService;
let frameSender: typeof import("./service").frameSender;
const saved = { root: process.env.REPOS_ROOT, host: process.env.REPOS_HOST_ROOT };
const USER = "operator";
const repos = ["noise", "proj", "zeta"].map((name, index) => ({
  id: name, name, path: name, createdAt: new Date(Date.UTC(2026, 0, index + 1)),
}));
const tasks = [
  { id: "id-9", shortId: "TASK-9", title: "Clean committed work", status: "IN_PROGRESS", agentBotId: "al", project: null },
  { id: "id-5", shortId: "TASK-5", title: "Edit on main", status: "COMPLETED", agentBotId: "byte", project: null },
];
/** Which turns the records name for a file; anything else is unmatched. */
const recorded: Record<string, string[]> = { "owned.txt": ["turn-al"], "shared.txt": ["turn-al", "turn-byte"] };
let recordsUp = true;
const asked: Array<{ path: string; binary: boolean; new_text: string }> = [];

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=al", "-c", "user.email=al@example.test", ...args], { cwd, encoding: "utf8" }).trim();
}

const candidate = (turn: string) => ({
  turn_id: turn, trigger_message_id: null, bot_id: turn.replace("turn-", ""), session_id: null, created_at: "2026-01-02T00:00:00Z",
  confidence: "exact", matched_changes: 1, dirty_changes: 1, candidate_changes: 1, dirty_coverage: 1, candidate_coverage: 1,
  dirty_hunks: [0], exact_transition: true, final_snapshot: true, prompt: "do the thing", truncated: false,
});

before(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), "repo-work-")));
  snapshot = path.join(root, "snapshot.json");
  for (const { name } of repos) {
    const dir = path.join(root, name);
    execFileSync("git", ["init", "-q", "-b", "main", dir]);
    await writeFile(path.join(dir, "a.txt"), "a\n");
    git(dir, "add", "a.txt");
    git(dir, "commit", "-q", "-m", "init");
  }
  // A folder full of leftovers in the first repository.
  const scratch = path.join(root, "noise", ".agent-work");
  await mkdir(scratch);
  await Promise.all(Array.from({ length: 250 }, (_, index) => writeFile(path.join(scratch, `s${index}.txt`), "x\n")));
  const main = path.join(root, "proj");
  for (const file of ["owned.txt", "shared.txt", "mystery.txt"]) await writeFile(path.join(main, file), `${file}\n`);
  await writeFile(path.join(root, "outside.txt"), "must never be read\n");
  await symlink(path.join(root, "outside.txt"), path.join(main, "external-link"));
  git(main, "worktree", "add", "-q", "-b", "al/TASK-9-thing", path.join(root, ".wt-proj-al"));
  await writeFile(path.join(root, ".wt-proj-al", "b.txt"), "b\n");
  git(path.join(root, ".wt-proj-al"), "add", "b.txt");
  git(path.join(root, ".wt-proj-al"), "commit", "-q", "-m", "TASK-9: add b");
  git(main, "worktree", "add", "-q", "-b", "caid/TASK-77-guess", path.join(root, ".wt-proj-caid"));
  await writeFile(path.join(root, ".wt-proj-caid", "script.txt"), "script\n");
  git(main, "worktree", "add", "-q", "-b", "stranger/TASK-78-guess", path.join(root, ".wt-proj-stranger"));
  await writeFile(path.join(root, ".wt-proj-stranger", "clue.txt"), "clue\n");
  await writeFile(path.join(root, "zeta", "late.txt"), "real work\n");

  process.env.REPOS_ROOT = root;
  process.env.REPOS_HOST_ROOT = root;
  mock.module("../prisma", { namedExports: { prisma: {
    trackedRepo: {
      findMany: async () => repos,
      findUnique: async ({ where }: { where: { id: string } }) => repos.find((repo) => repo.id === where.id) ?? null,
    },
    agentTask: { findMany: async ({ where }: { where: { OR: [{ shortId: { in: string[] } }, { id: { in: string[] } }] } }) =>
      tasks.filter((task) => where.OR[0].shortId.in.includes(task.shortId) || where.OR[1].id.in.includes(task.id)) },
  } } });
  mock.module("../llmUrl", { namedExports: { resolveLlmUrl: async () => "http://records.test" } });
  mock.module("../botInfo", { namedExports: { listBots: async () => ["al", "byte", "caid"].map((slug) => ({ slug })) } });
  mock.module("../taskConversationStore", { namedExports: {
    resolveTaskAssociationsBatch: async () => ({
      byTurnId: { "turn-byte": { status: "unique", task: tasks[1], matches: [{ task: tasks[1], session: { userId: USER } }] } },
      byTriggerMessageId: {},
    }),
  } });
  mock.method(globalThis, "fetch", async (_url: string | URL | Request, init?: RequestInit) => {
    if (!recordsUp) return new Response("down", { status: 503 });
    const input = JSON.parse(String(init?.body)) as { files: Array<{ repo_id: string; path: string; staged: boolean; binary: boolean; new_text: string }> };
    asked.push(...input.files);
    return Response.json({ truncated: false, files: input.files.map((file) => {
      const turns = recorded[file.path] ?? [];
      return { ...file, ownership: turns.length ? "owned" : "unattributed", unmatched_changes: turns.length ? 0 : 1, candidates: turns.map(candidate) };
    }) });
  });
  ({ RepoWorkService: Service, frameSender } = await import("./service"));
  service = new Service({ snapshotFile: snapshot, reconcileMs: 3_600_000, debounceMs: 20 });
});

after(async () => {
  service?.stop();
  for (const [key, value] of [["REPOS_ROOT", saved.root], ["REPOS_HOST_ROOT", saved.host]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  mock.restoreAll();
  await rm(root, { recursive: true, force: true });
});

async function read(from = service): Promise<RepoWorkFrame> {
  await from.current(USER);
  await from.settled(USER);
  return frameSender()(await from.current(USER))!;
}

async function until(check: (frame: RepoWorkFrame) => boolean): Promise<RepoWorkFrame> {
  for (let tries = 0; tries < 100; tries += 1) {
    const frame = frameSender()(await service.current(USER))!;
    if (check(frame)) return frame;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the change never showed");
}

const holding = (frame: RepoWorkFrame, file: string): WorkRow =>
  frame.rows.find((row) => row.fileKeys.some((key) => key.endsWith(`\0${file}`)))!;

test("every repository's work shows with the owners its records and copies prove", async () => {
  const frame = await read();
  assert.deepEqual(frame.repos.map((repo) => [repo.name, repo.scratchFiles]), [["noise", 250], ["proj", 0], ["zeta", 0]]);
  assert.equal(frame.ready, true);
  assert.equal(frame.updating, false);

  const owned = holding(frame, "owned.txt");
  assert.deepEqual([owned.state, owned.ownership, owned.bots, owned.mainFolder], ["editing", "known", ["al"], true], "a dirty main folder");
  const shared = holding(frame, "shared.txt");
  assert.deepEqual([shared.ownership, shared.bots, shared.task], ["shared", ["al", "byte"], null], "two bots, so no single owner or task");
  assert.equal(holding(frame, "mystery.txt").ownership, "none");

  const committed = frame.rows.find((row) => row.task?.shortId === "TASK-9")!;
  assert.deepEqual([committed.state, committed.fileKeys, committed.commitCount, committed.bots], ["unmerged", [], 1, ["al"]], "a clean checkout still has its commits");
  assert.equal(committed.title, "Clean committed work");

  const clue = holding(frame, "clue.txt");
  assert.deepEqual([clue.ownership, clue.bots, clue.task, clue.branch], ["none", [], null, "stranger/TASK-78-guess"], "a branch naming no bot is shown, not believed");
  const script = holding(frame, "script.txt");
  assert.deepEqual([script.ownership, script.bots, script.task?.shortId, script.state], ["known", ["caid"], "TASK-77", "editing"], "edits no turn recorded, in a bot's own copy");
  assert.equal(holding(frame, "late.txt").repoId, "zeta", "scratch files elsewhere never push real work out");
});

test("a link's target is never read or sent", () => {
  const link = asked.find((file) => file.path === "external-link")!;
  assert.deepEqual([link.binary, link.new_text], [true, ""]);
  assert.ok(!JSON.stringify(asked).includes("must never be read"));
});

test("a change arrives by itself, and a stream sends only what moved", async () => {
  const next = frameSender();
  const frames: RepoWorkFrame[] = [];
  const stop = await service.subscribe(USER, (payload) => { const frame = next(payload); if (frame) frames.push(frame); });
  const first = frames[0];
  await writeFile(path.join(root, "zeta", "late.txt"), "real work, continued\n");
  const key = holding(first, "late.txt").id;
  for (let tries = 0; tries < 100 && !frames.slice(1).some((frame) => frame.trees.length); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  stop();
  const later = frames.slice(1);
  assert.ok(later.length > 0);
  assert.deepEqual([...new Set(later.flatMap((frame) => frame.trees.map((tree) => tree.repo.id)))], ["zeta"]);
  assert.ok(later.every((frame) => frame.rows.every((row) => row.id === key) && frame.rowIds.length === first.rowIds.length));
});

test("committed work leaves the open list without a refresh", async () => {
  git(path.join(root, "zeta"), "add", "late.txt");
  git(path.join(root, "zeta"), "commit", "-q", "-m", "TASK-5: late");
  const frame = await until((next) => !holding(next, "late.txt") && next.rows.some((row) => row.repoId === "zeta" && row.task?.shortId === "TASK-5"));
  assert.equal(frame.rows.find((row) => row.repoId === "zeta" && row.task?.shortId === "TASK-5")!.state, "merged");
});

test("a folder that cannot be read keeps its last changes and says so", async () => {
  const gitDir = path.join(root, "zeta", ".git");
  await writeFile(path.join(root, "zeta", "kept.txt"), "kept\n");
  await until((frame) => Boolean(holding(frame, "kept.txt")));
  await rename(gitDir, `${gitDir}-away`);
  try {
    const frame = await read();
    assert.ok(frame.warnings.some((warning) => warning.startsWith("zeta:")), "never looks clean");
    assert.equal(holding(frame, "kept.txt").stale, true);
    const zeta = frame.repos.find((repo) => repo.id === "zeta")!;
    assert.ok(zeta.error && Date.parse(zeta.savedAt!) <= Date.now(), "says when it was last read");
    assert.equal(frame.rows.find((row) => row.repoId === "zeta" && row.state === "merged")!.stale, true, "landed work is not shown as current either");
    assert.ok(frame.rows.filter((row) => row.repoId === "proj").every((row) => !row.stale));
  } finally {
    await rename(`${gitDir}-away`, gitDir);
  }
  const back = await read();
  assert.equal(holding(back, "kept.txt").stale, false);
  assert.equal(back.repos.find((repo) => repo.id === "zeta")!.savedAt, null);
});

test("without turn records an edit says its owner was not checked", async () => {
  recordsUp = false;
  try {
    await writeFile(path.join(root, "zeta", "unasked.txt"), "x\n");
    const frame = await until((next) => holding(next, "unasked.txt")?.ownership === "unavailable");
    assert.equal(holding(frame, "owned.txt").ownership, "known", "answers already found stand");
  } finally { recordsUp = true; }
});

test("a dumped-in folder never hides a file or its task", async () => {
  const dump = path.join(root, "zeta", "dump");
  await mkdir(dump);
  await Promise.all(Array.from({ length: 2_100 }, (_, index) => writeFile(path.join(dump, `f${index}.txt`), "x\n")));
  recorded["zz-last.txt"] = ["turn-byte"];
  await writeFile(path.join(root, "zeta", "zz-last.txt"), "real work\n");
  try {
    const frame = await read();
    assert.equal(holding(frame, "zz-last.txt").task?.shortId, "TASK-5");
    const listed = frame.rows.flatMap((row) => row.fileKeys).filter((key) => key.includes("\0dump/"));
    assert.equal(new Set(listed).size, 2_100);
  } finally {
    await rm(dump, { recursive: true });
    await rm(path.join(root, "zeta", "zz-last.txt"));
  }
});

test("after a restart the saved copy shows at once, marked as updating", async () => {
  await service.save();
  assert.ok(!(await import("node:fs")).readFileSync(snapshot, "utf8").includes("do the thing"), "prompts are not saved");
  const next = new Service({ snapshotFile: snapshot, reconcileMs: 3_600_000 });
  try {
    const frame = frameSender()(await next.current(USER))!;
    assert.equal(frame.updating, true);
    assert.deepEqual(holding(frame, "owned.txt").bots, ["al"]);
    assert.equal((await read(next)).updating, false);
  } finally { next.stop(); }
});

test("someone who stopped opening the page is no longer kept ready, and still gets it when they return", async () => {
  const file = path.join(root, "idle-snapshot.json");
  const idle = new Service({ snapshotFile: file, reconcileMs: 3_600_000, idleUserMs: 0 });
  const savedUsers = async () => {
    await idle.save();
    return (JSON.parse(await readFile(file, "utf8")) as { users: Array<{ id: string }> }).users.map((user) => user.id);
  };
  try {
    const stop = await idle.subscribe(USER, () => {});
    await idle.settled(USER);
    assert.deepEqual(await savedUsers(), [USER], "kept while the page is open");
    stop();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await idle.refresh();
    assert.deepEqual(await savedUsers(), []);
    assert.ok(holding(frameSender()(await idle.current(USER))!, "owned.txt"));
  } finally { idle.stop(); }
});

test("a change made while nobody looked shows as updating, then arrives, when the page opens", async () => {
  await read();
  const file = path.join(root, "zeta", "overnight.txt");
  await writeFile(file, "x\n");
  await new Promise((resolve) => setTimeout(resolve, 200));
  const frames: RepoWorkFrame[] = [];
  const next = frameSender();
  const stop = await service.subscribe(USER, (payload) => { const frame = next(payload); if (frame) frames.push(frame); });
  try {
    assert.equal(holding(frames[0], "overnight.txt"), undefined, "nothing was read while nobody looked");
    for (let tries = 0; tries < 100 && frames.at(-1)!.updating !== false; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    for (let tries = 0; tries < 100 && !frames.some((frame) => holding(frame, "overnight.txt")); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(frames.some((frame) => frame.updating), "says it is catching up");
    assert.ok(frames.some((frame) => holding(frame, "overnight.txt")));
    assert.equal(frames.at(-1)!.updating, false);
  } finally {
    stop();
    await rm(file);
  }
});

test("a preview reads only while its page is open", async () => {
  const preview = new Service({ snapshotFile: null, reconcileMs: 3_600_000, onlyWhileOpen: true });
  const watching = () => (preview as unknown as { stopWatching: unknown }).stopWatching !== null;
  const stop = await preview.subscribe(USER, () => {});
  assert.equal(watching(), true);
  stop();
  assert.equal(watching(), false);
});
