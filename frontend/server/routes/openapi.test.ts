import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { buildOpenApi, createOpenApiRoutes, openApiPath } from "./openapi";

test("openapi: names path params (TASK-3418)", () => {
  assert.equal(openApiPath("/api/tasks/:id/steps/:stepId{[0-9]+}"), "/api/tasks/{id}/steps/{stepId}");
});

test("openapi: keeps /api endpoints only, skips middleware, dedupes", () => {
  const spec = buildOpenApi([
    { method: "ALL", path: "/api/*" },
    { method: "GET", path: "/api/playground" },
    { method: "GET", path: "/api/playground" },
    { method: "POST", path: "/api/playground/:id/delete" },
    { method: "GET", path: "/health" },
  ]) as { paths: Record<string, Record<string, { parameters?: unknown[] }>> };
  assert.deepEqual(Object.keys(spec.paths), ["/api/playground", "/api/playground/{id}/delete"]);
  assert.equal(spec.paths["/api/playground/{id}/delete"].post.parameters?.length, 1);
});

test("openapi: serves the live table, including routes added after mounting", async () => {
  const app = new Hono();
  app.route("/", createOpenApiRoutes(() => app.routes));
  app.get("/api/late", (c) => c.text("x"));
  const res = await app.request("/api/openapi.json");
  const body = await res.json() as { paths: Record<string, unknown> };
  assert.deepEqual(Object.keys(body.paths), ["/api/late", "/api/openapi.json"]);
});
