// TASK-1697: a stale Prisma client degrades to a loud 503, never a crash loop.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { Prisma } from "@prisma/client";
import { driftGate, liveRoutes, LIVE_PATH } from "./driftGate";
import { prismaClientDriftMessage } from "./prismaClientDrift";

function appWith(drift: string | null) {
  const app = new Hono();
  app.route("/", liveRoutes(drift));
  app.use("/api/*", driftGate(drift));
  app.get("/api/tasks", (c) => c.json({ ok: true }));
  return app;
}

test("current client: live is ok and /api passes through", async () => {
  const app = appWith(null);
  const live = await app.request(LIVE_PATH);
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { status: "ok" });
  assert.equal((await app.request("/api/tasks")).status, 200);
});

test("drift: live and every /api route are 503 with the message", async () => {
  const app = appWith("client out of date: run pnpm db:generate");
  for (const p of [LIVE_PATH, "/api/tasks"]) {
    const res = await app.request(p);
    assert.equal(res.status, 503, p);
    assert.match(((await res.json()) as { error: string }).error, /db:generate/);
  }
});

test("the 00:52Z shape (schema gained a model the client lacks) yields a message, not a throw", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "drift-"));
  const schema = path.join(dir, "schema.prisma");
  writeFileSync(schema, "model DefinitelyNotGenerated1697 {\n  id String @id\n}\n");
  const msg = prismaClientDriftMessage(schema, Prisma.dmmf);
  assert.ok(msg && /DefinitelyNotGenerated1697/.test(msg));
});
