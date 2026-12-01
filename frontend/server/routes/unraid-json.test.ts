import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";

let app: Hono<AppEnv>;
const writes: unknown[] = [];
before(async () => {
  const write = async () => { writes.push({}); return {}; };
  mock.module("../lib/prisma", { namedExports: { prisma: {
    unraidContainerGroup: { aggregate: write, create: write, update: write },
    unraidContainer: { findUnique: write, upsert: write },
  } } });
  const { registerUnraidContainerRoutes } = await import("./unraid-containers");
  const { registerUnraidContainerGroupRoutes } = await import("./unraid-container-groups");
  app = new Hono<AppEnv>();
  registerUnraidContainerRoutes(app);
  registerUnraidContainerGroupRoutes(app);
});
after(() => mock.restoreAll());

for (const [method, path] of [
  ["POST", "/api/unraid/container-groups"],
  ["PATCH", "/api/unraid/container-groups"],
  ["PATCH", "/api/unraid/containers"],
]) {
  test(`${method} ${path} treats malformed JSON as 400 without writes`, async () => {
    const response = await app.request(path, {
      method, headers: { "Content-Type": "application/json" }, body: "{",
    });
    assert.equal(response.status, 400);
    assert.deepEqual(writes, []);
  });
}
