import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpsServiceRoutes } from "./ops-services";
import type { OpsServiceDetails } from "../lib/opsHealth";

const observation = (): OpsServiceDetails => ({
  inventoryObservedAt: "2026-10-29T18:00:00Z", catalogObservedAt: "2026-10-29T18:00:00Z", catalogFresh: true,
  services: [
    { id: "bawthub.frontend", project: "bawthub", service: "frontend", instances: [{
      instanceId: "0123456789abcdef", name: "operator-private-container-name", state: "running", health: "healthy", startedAt: null, restartCount: 3,
    }], capabilities: [{ operation: "bawthub.restart-frontend", action: "restart", args: {} }] },
    { id: "llm-bawt.app", project: "llm-bawt", service: "app", instances: [], capabilities: [] },
    { id: "llm-bawt-ops-worker.ops-worker", project: "llm-bawt-ops-worker", service: "ops-worker", instances: [], capabilities: [] },
    { id: "another.redis", project: "another", service: "redis", instances: [], capabilities: [] },
  ],
});

test("service API filters by exact project and emits no Docker name or legacy customization", async () => {
  const app = createOpsServiceRoutes(async () => observation(), () => new Set(["bawthub", "llm-bawt"]));
  const response = await app.request("/api/system/ops/services");
  assert.equal(response.status, 200);
  const body = await response.json() as { services: Array<{ id: string; instances: unknown[] }> };
  assert.deepEqual(body.services.map((s) => s.id), ["bawthub.frontend", "llm-bawt.app"]);
  assert.deepEqual(body.services[0].instances[0], {
    instanceId: "0123456789abcdef", state: "running", health: "healthy", startedAt: null, restartCount: 3,
  });
  assert.equal(JSON.stringify(body).includes("operator-private-container-name"), false);
});

test("unavailable inventory is an error, not an empty service list", async () => {
  const app = createOpsServiceRoutes(async () => { throw new Error("ops inventory stale"); }, () => new Set(["bawthub"]));
  const response = await app.request("/api/system/ops/services");
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "ops inventory stale" });
});

test("catalog outage retains instances but no actions, and invalid config fails visibly", async () => {
  const app = createOpsServiceRoutes(async () => ({ ...observation(), catalogFresh: false,
    services: observation().services.map((service) => ({ ...service, capabilities: null })) }), () => new Set(["bawthub"]));
  const response = await app.request("/api/system/ops/services");
  assert.equal(response.status, 200);
  const body = await response.json() as { catalogFresh: boolean; services: Array<{ capabilities: unknown }> };
  assert.equal(body.catalogFresh, false);
  assert.equal(body.services[0].capabilities, null);
  const bad = createOpsServiceRoutes(async () => observation(), () => { throw new Error("bad project config"); });
  assert.equal((await bad.request("/api/system/ops/services")).status, 503);
});
