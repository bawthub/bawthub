import assert from "node:assert/strict";
import test, { after, before, beforeEach, mock } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";

let root: string;
let outside: string;
let app: Hono;
let status = 201;
let payload: unknown;
let fetchError: Error | null = null;
let bodyError: Error | null = null;
let dbError = false;
let existing: { id: string; name: string; path: string } | null = null;
let writes: unknown[] = [];
let calls: Array<{ url: string; init?: RequestInit }> = [];
let serviceToken: string | null = "server-only-token";
let timeouts: number[] = [];
const oldRoot = process.env.REPOS_ROOT;

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "repos-clone-"));
  outside = await fs.mkdtemp(path.join(os.tmpdir(), "repos-outside-"));
  await fs.mkdir(path.join(root, "project", ".git"), { recursive: true });
  await fs.mkdir(path.join(root, "no-git"));
  await fs.mkdir(path.join(outside, ".git"));
  await fs.symlink(outside, path.join(root, "escape"));
  await fs.mkdir(path.join(root, "git-link"));
  await fs.symlink(path.join(outside, ".git"), path.join(root, "git-link", ".git"));
  process.env.REPOS_ROOT = root;
  mock.module("../lib/llmUrl", { namedExports: { resolveLlmUrl: async () => "https://app.test" } });
  mock.module("../lib/auth/serviceToken", { namedExports: {
    readServiceToken: () => serviceToken,
    ServiceTokenError: class ServiceTokenError extends Error {},
  } });
  mock.module("../lib/prisma", { namedExports: { prisma: { trackedRepo: {
    findUnique: async () => existing,
    upsert: async (input: { create: { name: string; path: string }; update: object }) => {
      writes.push(input);
      if (dbError) throw new Error("sensitive database failure");
      return existing ?? { id: "created", ...input.create };
    },
  } } } });
  mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    if (fetchError) throw fetchError;
    const response = new Response(JSON.stringify(payload), { status });
    if (bodyError) Object.defineProperty(response, "json", { value: async () => { throw bodyError; } });
    return response;
  });
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  mock.method(AbortSignal, "timeout", (ms: number) => {
    timeouts.push(ms);
    return timeout(ms);
  });
  app = new Hono();
  app.route("/", (await import("./repos")).repoRoutes);
});

beforeEach(() => {
  status = 201;
  payload = { name: "project", path: "project", branch: "main" };
  fetchError = null;
  bodyError = null;
  dbError = false;
  existing = null;
  writes = [];
  calls = [];
  serviceToken = "server-only-token";
  timeouts = [];
});

after(async () => {
  mock.restoreAll();
  if (oldRoot === undefined) delete process.env.REPOS_ROOT;
  else process.env.REPOS_ROOT = oldRoot;
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(outside, { recursive: true, force: true });
});

const request = (body: unknown = { url: "https://github.com/org/project.git" }) =>
  app.request("/api/repos/clone", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer browser-token" },
    body: JSON.stringify(body),
  });

test("forwards only clone inputs with server auth and automatically tracks the mounted repository", async () => {
  const response = await request({ url: "https://github.com/org/project.git", name: " project ", branch: " feature/work ", ignored: "not forwarded" });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { repo: { id: "created", name: "project", path: "project" } });
  assert.equal(calls[0].url, "https://app.test/v1/workspace/clone");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(new Headers(calls[0].init?.headers).get("authorization"), "Bearer server-only-token");
  assert.equal(calls[0].init?.redirect, "error");
  assert.ok(calls[0].init?.signal);
  assert.deepEqual(timeouts, [130_000]);
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { url: "https://github.com/org/project.git", name: "project", branch: "feature/work" });
  assert.deepEqual(writes, [{ where: { path: "project" }, create: { name: "project", path: "project" }, update: {} }]);
});

test("preserves the existing tracked row if another request wins tracking", async () => {
  existing = { id: "winner", name: "Keep this name", path: "project" };
  const response = await request();
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { repo: existing });
});

test("recovers a concurrent insert even if Prisma emulates the upsert", async () => {
  dbError = true;
  existing = { id: "race-winner", name: "Original", path: "project" };
  const response = await request();
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { repo: existing });
});

for (const url of [
  "https://token@github.com/org/repo", "https://user:secret@github.com/org/repo",
  "https://github.com/org/repo?token=secret", "https://github.com/org/repo#secret",
  "ssh://user:secret@github.com/org/repo", "ssh://secret@github.com/org/repo",
  "file:///secret", "/tmp/repo", "https://github.com\\@secret/org/repo",
]) {
  test(`rejects credential-bearing or unsupported URL variant ${url.split(":")[0]} before forwarding`, async () => {
    const response = await request({ url });
    assert.equal(response.status, 400);
    assert.equal(calls.length, 0);
    assert.doesNotMatch(await response.text(), /secret|token@/);
  });
}

for (const url of ["git@github.com:org/project.git", "ssh://git@github.com/org/project.git"]) {
  test("allows the fixed Git SSH transport user without a credential", async () => {
    assert.equal((await request({ url })).status, 201);
  });
}

for (const body of [null, [], {}, { url: 1 }, { url: "https://github.com/org/repo", name: 123 }, { url: "https://github.com/org/repo", branch: "\nsecret" }]) {
  test("rejects malformed clone inputs before forwarding", async () => {
    assert.equal((await request(body)).status, 400);
    assert.equal(calls.length, 0);
  });
}

for (const code of [400, 409, 503, 504, 502]) {
  test(`keeps upstream ${code} status but never exposes upstream detail`, async () => {
    status = code;
    payload = { detail: "git https://secret-token@host/repo failed" };
    const response = await request();
    assert.equal(response.status, code);
    assert.doesNotMatch(await response.text(), /secret-token|https:/);
    assert.equal(writes.length, 0);
  });
}

for (const [code, pattern, expected] of [
  ["clone_no_access", /not found, or this install's Git login can't read it/, 403],
  ["clone_branch_not_found", /branch doesn't exist/, 422],
  ["clone_network", /Couldn't reach the Git server/, 502],
] as const) {
  test(`a classified clone failure ${code} gets its own static reason`, async () => {
    status = 502;
    payload = { detail: { code, message: "git https://secret-token@host/repo failed" } };
    const response = await request();
    assert.equal(response.status, expected);
    const body = (await response.json()) as { code?: string; error: string };
    assert.equal(body.code, code);
    assert.match(body.error, pattern);
    assert.doesNotMatch(JSON.stringify(body), /secret-token|https:/);
  });
}

test("an unknown or inherited clone failure code keeps the generic message", async () => {
  for (const code of ["made_up", "constructor", "__proto__"]) {
    status = 502;
    payload = { detail: { code, message: "sensitive" } };
    const body = await (await request()).json();
    assert.deepEqual(body, { error: "Git could not clone this repository. Check access, URL and branch." });
  }
});

test("GitHub disconnection gets safe actionable connection help", async () => {
  status = 503;
  payload = { detail: { code: "github_not_connected", message: "secret" } };
  const response = await request();
  assert.deepEqual(await response.json(), {
    error: "GitHub is not connected. Connect GitHub in Providers, then try again.",
    code: "github_not_connected",
  });
});

test("an unconfigured service bearer never sends an unauthenticated clone", async () => {
  serviceToken = null;
  assert.equal((await request()).status, 503);
  assert.equal(calls.length, 0);
  assert.equal(writes.length, 0);
});

for (const statusCode of [401, 403, 422, 500]) {
  test(`unexpected upstream ${statusCode} becomes a safe gateway error`, async () => {
    status = statusCode;
    payload = { detail: { code: "sensitive-code", message: "sensitive upstream diagnostics" } };
    const response = await request();
    assert.equal(response.status, statusCode === 401 || statusCode === 500 ? 503 : 502);
    assert.doesNotMatch(await response.text(), /sensitive/);
    assert.equal(writes.length, 0);
  });
}

for (const failure of [new Error("secret transport error"), Object.assign(new Error("secret"), { name: "TimeoutError" })]) {
  test("transport failure is safe and does not track", async () => {
    fetchError = failure;
    const response = await request();
    assert.equal(response.status, failure.name === "TimeoutError" ? 504 : 503);
    assert.doesNotMatch(await response.text(), /secret/);
    assert.equal(writes.length, 0);
  });
}

test("a timeout reading the app response body stays a timeout, not a malformed clone", async () => {
  bodyError = Object.assign(new Error("secret body failure"), { name: "TimeoutError" });
  const response = await request();
  assert.equal(response.status, 504);
  assert.doesNotMatch(await response.text(), /secret/);
  assert.equal(writes.length, 0);
});

test("a non-JSON app response gets safe recovery without tracking", async () => {
  bodyError = new SyntaxError("secret upstream HTML");
  const response = await request();
  assert.equal(response.status, 502);
  const text = await response.text();
  assert.match(text, /Browse folders/);
  assert.doesNotMatch(text, /secret/);
  assert.equal(writes.length, 0);
});

for (const result of [
  null, [], "unexpected", {}, { path: "project" },
  { name: "project", path: "/repos/project" },
  { name: "", path: "project" }, { name: "x".repeat(256), path: "project" },
  { name: "bad\nname", path: "project" },
  { name: "project", path: "project", branch: 123 },
  { name: "project", path: "project", branch: "" },
  { name: "project", path: "project", branch: "bad\nbranch" },
]) {
  test("rejects malformed app success metadata without tracking", async () => {
    payload = result;
    const response = await request();
    assert.equal(response.status, 502);
    assert.match(await response.text(), /Browse folders/);
    assert.equal(writes.length, 0);
  });
}

test("the app may omit the optional branch", async () => {
  payload = { name: "project", path: "project" };
  assert.equal((await request()).status, 201);
});

for (const unsafe of ["../project", "/project", "nested/project", "project/..", ".", ".hidden", "escape", "no-git", "missing", "git-link", "C:\\project", "project\n"]) {
  test("rejects unsafe, absent, or non-Git result paths without tracking", async () => {
    payload = { name: "project", path: unsafe };
    const response = await request();
    assert.equal(response.status, 502);
    assert.match(await response.text(), /Browse folders/);
    assert.equal(writes.length, 0);
  });
}

test("database failure leaves the clone untouched and offers browse recovery", async () => {
  dbError = true;
  const response = await request();
  assert.equal(response.status, 502);
  const text = await response.text();
  assert.match(text, /Browse folders/);
  assert.doesNotMatch(text, /sensitive/);
  assert.equal((await fs.stat(path.join(root, "project", ".git"))).isDirectory(), true);
});
