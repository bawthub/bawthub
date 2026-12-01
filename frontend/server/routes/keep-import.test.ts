import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";
import type { Hono } from "hono";
import type { AppEnv } from "../lib/env";

let app: Hono<AppEnv>;
let committed = 0;
before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: {
    keepImportSource: { findFirst: async () => ({ account: "fixture", noteName: "notes/fixture" }) },
  } } });
  mock.module("../lib/keepImport", { namedExports: {
    fetchKeepList: async () => ({ account: "fixture" }),
    selectKeepSource: async () => ({}),
    uniqueKeepItems: () => [],
    syncKeepSource: async () => { committed++; throw new Error("second item failed"); },
  } });
  const { keepImportRoutes } = await import("./keep-import");
  app = keepImportRoutes;
});
after(() => mock.restoreAll());

test("sync does not claim nothing was imported after a partial per-item commit", async () => {
  const response = await app.request("https://fixture.test/api/tasks/integrations/keep/sync", {
    method: "POST", headers: { origin: "https://fixture.test" },
  });
  assert.equal(response.status, 502);
  assert.equal(committed, 1);
  const { error } = await response.json() as { error: string };
  assert.doesNotMatch(error, /nothing new was imported/i);
  assert.match(error, /some items may have been imported/i);
});

test("a forged forwarded host cannot authorize a Keep mutation", async () => {
  const prior = committed;
  const response = await app.request("https://fixture.test/api/tasks/integrations/keep/sync", {
    method: "POST", headers: { origin: "https://evil.example", "x-forwarded-host": "evil.example" },
  });
  assert.equal(response.status, 403);
  assert.equal(committed, prior);
});
