import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, mock } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";

let root: string;
let repoPath: string;
let app: Hono<AppEnv>;
let loadRepoDiff: typeof import("./repos").loadRepoDiff;
let UnsupportedRepoDiffError: typeof import("./repos").UnsupportedRepoDiffError;
let toHostPath: typeof import("./repos").toHostPath;
const oldRoot = process.env.REPOS_ROOT;
const oldHostRoot = process.env.REPOS_HOST_ROOT;
const repo = { id: "fixture", name: "fixture", path: "fixture" };
let repoLookups = 0;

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
    trackedRepo: { findMany: async () => [repo], findUnique: async () => { repoLookups += 1; return repo; } },
  } } });
  mock.module("../lib/llmUrl", { namedExports: { resolveLlmUrl: async () => "http://provenance.test" } });
  mock.module("../lib/taskConversationStore", { namedExports: {
    resolveTaskAssociationsBatch: async () => ({ byTurnId: {}, byTriggerMessageId: {} }),
  } });
  ({ loadRepoDiff, UnsupportedRepoDiffError, toHostPath } = await import("./repos"));
  const { repoWorkspaceRoutes } = await import("./repos-workspace");
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { setRequestUser(c, { id: "operator", email: null, via: "proxy" }); await next(); });
  app.route("/", repoWorkspaceRoutes);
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

test("one symlink cannot fail workspace attribution or expose its target contents", async () => {
  let input: { files: Array<Record<string, unknown>>; status_fingerprint: string } | undefined;
  const fetchMock = mock.method(globalThis, "fetch", async (_url: string | URL | Request, init?: RequestInit) => {
    input = JSON.parse(String(init?.body));
    return Response.json({
      generated_at: new Date().toISOString(), status_fingerprint: input!.status_fingerprint,
      files: input!.files.map((file) => ({ ...file, ownership: "unattributed", candidates: [], unmatched_changes: 0 })),
      turns: [], warnings: [], truncated: false,
    });
  });
  try {
    const response = await app.request("/api/repos/workspace/provenance", { method: "POST" });
    assert.equal(response.status, 200);
    assert.ok(input);
    assert.equal(input.files.length, 3);
    assert.equal(input.files.find((file) => file.path === "normal.txt")?.new_text, "ordinary dirty file\n");
    for (const name of ["external-link", "internal-link"]) {
      const file: Record<string, unknown> | undefined = input.files.find((candidate) => candidate.path === name);
      assert.equal(file?.binary, true);
      assert.equal(file?.truncated, true);
      assert.equal(file?.new_text, "");
      assert.deepEqual(file?.changes, []);
    }
    assert.ok(!JSON.stringify(input).includes("must never be read"));
    const body = await response.json() as { files: unknown[]; warnings: string[]; truncated: boolean };
    assert.equal(body.files.length, 3);
    assert.equal(body.warnings.length, 2);
    assert.match(body.warnings.join("\n"), /external-link/);
    assert.equal(body.truncated, true);
  } finally { fetchMock.mock.restore(); }
});

test("a file that stops being dirty after the status scan is skipped, not a 502 (TASK-2210)", async () => {
  const { loadWorkspaceStatus } = await import("./repos-workspace");
  const stale = path.join(repoPath, "stale.txt");
  await writeFile(stale, "dirty when the scan ran\n");
  const scanned = await loadWorkspaceStatus(); // provenance reuses this recent scan
  assert.ok(scanned.repos[0].files.some((file) => file.path === "stale.txt"));
  await rm(stale);
  let input: { files: Array<Record<string, unknown>>; status_fingerprint: string } | undefined;
  const fetchMock = mock.method(globalThis, "fetch", async (_url: string | URL | Request, init?: RequestInit) => {
    input = JSON.parse(String(init?.body));
    return Response.json({
      generated_at: new Date().toISOString(), status_fingerprint: input!.status_fingerprint,
      files: input!.files.map((file) => ({ ...file, ownership: "unattributed", candidates: [], unmatched_changes: 0 })),
      turns: [], warnings: [], truncated: false,
    });
  });
  try {
    const lookupsBefore = repoLookups;
    const response = await app.request("/api/repos/workspace/provenance", { method: "POST" });
    assert.equal(response.status, 200);
    assert.equal(repoLookups, lookupsBefore, "provenance reuses the scan's paths instead of re-resolving repos");
    assert.ok(input);
    assert.ok(!input.files.some((file) => file.path === "stale.txt"));
    assert.ok(input.files.some((file) => file.path === "normal.txt"));
    const body = await response.json() as { warnings: string[] };
    assert.match(body.warnings.join("\n"), /stale\.txt: changed during the scan/);
  } finally { fetchMock.mock.restore(); }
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

test("a status request made mid-scan gets a scan that started after it (TASK-2032)", async () => {
  const { loadWorkspaceStatus } = await import("./repos-workspace");
  await new Promise((resolve) => setTimeout(resolve, 3100)); // let earlier tests' recent scan expire
  const first = loadWorkspaceStatus();
  const joined = loadWorkspaceStatus({ reuseRecent: true });
  await writeFile(path.join(repoPath, "mid-scan.txt"), "written while a scan ran\n");
  const fresh = loadWorkspaceStatus();
  const again = loadWorkspaceStatus();
  const [a, b, c, d] = await Promise.all([first, joined, fresh, again]);
  assert.equal(b.generatedAt, a.generatedAt, "provenance callers may join the running scan");
  assert.equal(d.generatedAt, c.generatedAt, "mid-scan callers share one follow-up scan");
  assert.ok(Date.parse(c.generatedAt) >= Date.parse(a.generatedAt));
  assert.ok(c.repos[0].files.some((file) => file.path === "mid-scan.txt"));
  await rm(path.join(repoPath, "mid-scan.txt"));
});

test("the cheap fingerprint changes for nested untracked files and further edits", async () => {
  const read = async () => ((await (await app.request("/api/repos/workspace/fingerprint")).json()) as { fingerprint: string }).fingerprint;
  const start = await read();
  await mkdir(path.join(repoPath, "newdir", "sub"), { recursive: true });
  await writeFile(path.join(repoPath, "newdir", "sub", "a.txt"), "a\n");
  const withDir = await read();
  assert.notEqual(withDir, start);
  await writeFile(path.join(repoPath, "newdir", "sub", "b.txt"), "b\n");
  const nested = await read();
  assert.notEqual(nested, withDir);
  await writeFile(path.join(repoPath, "normal.txt"), "ordinary dirty file, edited again and longer\n");
  assert.notEqual(await read(), nested);
  assert.equal(await read(), await read());
  await rm(path.join(repoPath, "newdir"), { recursive: true, force: true });
  await writeFile(path.join(repoPath, "normal.txt"), "ordinary dirty file\n");
});
