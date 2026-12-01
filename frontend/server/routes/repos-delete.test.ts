import assert from "node:assert/strict";
import test, { after, before, mock } from "node:test";
import { Prisma } from "@prisma/client";
import { Hono } from "hono";

let app: Hono;
let deleteError: unknown = null;

before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: {
    trackedRepo: { delete: async () => {
      if (deleteError) throw deleteError;
      return { id: "repo-1" };
    } },
  } } });
  const { repoRoutes } = await import("./repos");
  app = new Hono();
  app.route("/", repoRoutes);
});

after(() => mock.restoreAll());

function prismaError(code: string) {
  return new Prisma.PrismaClientKnownRequestError("mocked constraint", {
    code, clientVersion: Prisma.prismaVersion.client,
  });
}

test("delete refuses repositories with managed workspace identities", async () => {
  deleteError = prismaError("P2003");
  const response = await app.request("/api/repos/repo-1", { method: "DELETE" });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "repository has managed workspaces" });
});

test("delete retains not-found behavior for a missing repository", async () => {
  deleteError = prismaError("P2025");
  const response = await app.request("/api/repos/missing", { method: "DELETE" });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "repo not found" });
});

test("delete succeeds when no workspace restricts it", async () => {
  deleteError = null;
  const response = await app.request("/api/repos/repo-1", { method: "DELETE" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test("delete does not disguise database failure as a missing repository", async () => {
  deleteError = new Error("connection lost");
  const response = await app.request("/api/repos/repo-1", { method: "DELETE" });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Failed to delete repository" });
});
