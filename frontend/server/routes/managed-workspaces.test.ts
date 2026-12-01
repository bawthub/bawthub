import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, beforeEach, mock } from "node:test";
import { Prisma } from "@prisma/client";
import { Hono } from "hono";

let root: string;
let app: Hono;
const oldRoot = process.env.REPOS_ROOT;
const repo = { id: "repo-1", name: "Example", path: "example" };
const registrations: Array<Record<string, unknown>> = [];
let knownBot = true;
let directoryUnavailable = false;
let upsertFailure: unknown;
let concurrentFirstCreate = false;
let upsertCalls = 0;
let findUniqueCalls = 0;
let releaseFirstCreate: (() => void) | undefined;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "managed-workspaces-"));
  await mkdir(path.join(root, "example"));
  execFileSync("git", ["init", "--quiet", path.join(root, "example")]);
  process.env.REPOS_ROOT = root;
  mock.module("../lib/prisma", { namedExports: { prisma: {
    trackedRepo: { findMany: async () => [repo], findUnique: async () => repo },
    managedWorkspace: {
      findMany: async () => registrations,
      findUnique: async ({ where }: { where: { repoId_ownerBotId: { repoId: string; ownerBotId: string } } }) => {
        findUniqueCalls++;
        const { repoId, ownerBotId } = where.repoId_ownerBotId;
        return registrations.find((entry) => entry.repoId === repoId && entry.ownerBotId === ownerBotId) ?? null;
      },
      upsert: async ({ where }: { where: { repoId_ownerBotId: { repoId: string; ownerBotId: string } } }) => {
        upsertCalls++;
        if (upsertFailure) throw upsertFailure;
        if (concurrentFirstCreate && upsertCalls === 1) {
          await new Promise<void>((resolve) => { releaseFirstCreate = resolve; });
          throw new Prisma.PrismaClientKnownRequestError("Concurrent first create", {
            code: "P2002", clientVersion: "test",
          });
        }
        const { repoId, ownerBotId } = where.repoId_ownerBotId;
        let row = registrations.find((entry) => entry.repoId === repoId && entry.ownerBotId === ownerBotId);
        if (!row) {
          row = { id: "workspace-1", repoId, ownerBotId, path: null, branch: null,
            baseSha: null, headSha: null, activeTaskId: null, state: "UNAVAILABLE" };
          registrations.push(row);
        }
        releaseFirstCreate?.();
        return row;
      },
    },
  } } });
  mock.module("../lib/botInfo", { namedExports: { getBotInfo: async (
    _slug: string, options: { fresh?: boolean; throwOnError?: boolean },
  ) => {
    assert.deepEqual(options, { fresh: true, throwOnError: true });
    if (directoryUnavailable) throw new TypeError("fetch failed");
    return knownBot ? { slug: "bot-1" } : null;
  } } });
  const { internalManagedWorkspaceRoutes } = await import("./managed-workspaces");
  app = new Hono();
  app.route("/", internalManagedWorkspaceRoutes);
});

beforeEach(() => {
  registrations.length = 0;
  knownBot = true;
  directoryUnavailable = false;
  upsertFailure = undefined;
  concurrentFirstCreate = false;
  upsertCalls = 0;
  findUniqueCalls = 0;
  releaseFirstCreate = undefined;
});

after(async () => {
  if (oldRoot === undefined) delete process.env.REPOS_ROOT; else process.env.REPOS_ROOT = oldRoot;
  await rm(root, { recursive: true, force: true });
  mock.restoreAll();
});

test("reserve is idempotent, unavailable and nested beneath the tracked repo", async () => {
  for (let i = 0; i < 2; i++) {
    const response = await app.request("/internal/repo-workspaces/reserve", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoId: repo.id, ownerBotId: "bot-1" }),
    });
    assert.equal(response.status, 200);
    const body = await response.json() as { workspace: { id: string; state: string }; available: boolean };
    assert.equal(body.workspace.id, "workspace-1");
    assert.equal(body.workspace.state, "UNAVAILABLE");
    assert.equal(body.available, false);
  }
  assert.equal(registrations.length, 1);
  const response = await app.request("/internal/repo-workspaces?path=" + encodeURIComponent(`${root}/example/a.py`));
  assert.equal(response.status, 200);
  const body = await response.json() as {
    repositories: Array<{ id: string }>;
    workspaces: Array<{ id: string; kind: string; state: string }>;
    resolved: { workspaceId: string; kind: string };
  };
  assert.equal(body.repositories.length, 1);
  assert.deepEqual(body.workspaces.map((w) => [w.id, w.kind, w.state]), [
    ["canonical:repo-1", "canonical", "READY"],
    ["workspace-1", "isolated", "UNAVAILABLE"],
  ]);
  assert.deepEqual([body.resolved.workspaceId, body.resolved.kind], ["canonical:repo-1", "canonical"]);
});

test("invalid or unknown owner cannot reserve a permanent identity", async () => {
  for (const ownerBotId of ["", "../bot", "CAPITALS"]) {
    const response = await app.request("/internal/repo-workspaces/reserve", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoId: repo.id, ownerBotId }),
    });
    assert.equal(response.status, 400);
  }
  knownBot = false;
  try {
    const response = await app.request("/internal/repo-workspaces/reserve", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoId: repo.id, ownerBotId: "bot-2" }),
    });
    assert.equal(response.status, 422);
  } finally { knownBot = true; }
  assert.equal(registrations.length, 0);
  assert.equal(upsertCalls, 0);
});

test("directory outage returns 503 without reserving an identity", async () => {
  directoryUnavailable = true;
  const response = await app.request("/internal/repo-workspaces/reserve", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ repoId: repo.id, ownerBotId: "bot-1" }),
  });
  assert.equal(response.status, 503);
  assert.equal(registrations.length, 0);
  assert.equal(upsertCalls, 0);
});

test("concurrent first reservations return the same unavailable identity after P2002", async () => {
  concurrentFirstCreate = true;
  const reserve = () => app.request("/internal/repo-workspaces/reserve", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ repoId: repo.id, ownerBotId: "bot-1" }),
  });
  const responses = await Promise.all([reserve(), reserve()]);
  for (const response of responses) {
    assert.equal(response.status, 200);
    const body = await response.json() as { workspace: { id: string; state: string; repoId: string; ownerBotId: string }; available: boolean };
    assert.deepEqual([body.workspace.id, body.workspace.state, body.workspace.repoId, body.workspace.ownerBotId],
      ["workspace-1", "UNAVAILABLE", repo.id, "bot-1"]);
    assert.equal(body.available, false);
  }
  assert.equal(registrations.length, 1);
  assert.equal(upsertCalls, 2);
  assert.equal(findUniqueCalls, 1);
});

test("P2002 without the exact winning reservation remains an error", async () => {
  registrations.push({ id: "other", repoId: repo.id, ownerBotId: "bot-2", state: "UNAVAILABLE" });
  upsertFailure = new Prisma.PrismaClientKnownRequestError("Unique conflict", {
    code: "P2002", clientVersion: "test",
  });
  const response = await app.request("/internal/repo-workspaces/reserve", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ repoId: repo.id, ownerBotId: "bot-1" }),
  });
  assert.equal(response.status, 500);
  assert.equal(findUniqueCalls, 1);
  assert.equal(registrations.length, 1);
});

test("unrelated database errors are not recovered as successful reservations", async () => {
  upsertFailure = Object.assign(new Error("Database unavailable"), { code: "P1001" });
  const response = await app.request("/internal/repo-workspaces/reserve", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ repoId: repo.id, ownerBotId: "bot-1" }),
  });
  assert.equal(response.status, 500);
  assert.equal(findUniqueCalls, 0);
  assert.equal(registrations.length, 0);
});
