import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { registerDockerContainerRoutes } from "./docker-containers";
import type { AppEnv } from "../lib/env";

test("legacy container list, sync, and mutations return 410 without a daemon or DB", async () => {
  const routes = new Hono<AppEnv>();
  registerDockerContainerRoutes(routes);
  for (const [method, path] of [
    ["GET", "/api/docker/containers"],
    ["POST", "/api/docker/containers"],
    ["POST", "/api/docker/containers/opaque-id/restart"],
    ["POST", "/api/docker/containers/opaque-id/state"],
  ]) {
    const response = await routes.request(path, { method });
    assert.equal(response.status, 410, `${method} ${path}`);
    assert.match((await response.json() as { error: string }).error, /ops service catalog/);
  }
});
