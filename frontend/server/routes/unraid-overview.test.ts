// TASK-2211: the Unraid overview must not call the API healthy when its
// queries failed, and must judge disks by Unraid's own status names.
// Only the config resolver and fetch are fake; no network or database.
import assert from "node:assert/strict";
import { afterEach, before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";

let app: Hono<AppEnv>;
const originalFetch = globalThis.fetch;

before(async () => {
  mock.module("../lib/unraidConfig", {
    namedExports: {
      DEFAULT_UNRAID_URL: "http://unraid.test",
      UNRAID_NOT_CONFIGURED: "Unraid is not configured",
      resolveUnraidConfig: async () => ({ url: "http://unraid.test", apiKey: "k".repeat(16) }),
    },
  });
  const { registerUnraidOverviewRoutes } = await import("./unraid-overview");
  app = new Hono<AppEnv>();
  registerUnraidOverviewRoutes(app);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

type Reply = { status?: number; body: unknown } | Error;

/** Answer each fixed query by its operation name (UnraidInfo, UnraidArray, ...). */
function stubUnraid(replies: Record<string, Reply>): void {
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const query = JSON.parse(String(init?.body ?? "{}")).query as string;
    const operation = /query\s+(\w+)/.exec(query)?.[1] ?? "";
    const reply = replies[operation] ?? { status: 500, body: { errors: [{ message: `${operation} failed` }] } };
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  }) as typeof fetch;
}

type Check = { key: string; status: string; value?: string };
type Overview = {
  ok: boolean;
  errors: string[];
  metrics: {
    storage: { diskCount: number; healthyDiskCount: number; warningDiskCount: number };
    health: { status: string; checks: Check[] };
  };
};

async function overview(): Promise<{ status: number; body: Overview }> {
  const response = await app.request("/api/unraid/overview");
  return { status: response.status, body: (await response.json()) as Overview };
}

function check(body: Overview, key: string): Check | undefined {
  return body.metrics.health.checks.find((item) => item.key === key);
}

test("every query failing is reported as unavailable, not healthy", async () => {
  stubUnraid({});
  const { status, body } = await overview();
  assert.equal(status, 502);
  assert.equal(body.ok, false);
  assert.equal(check(body, "api")?.status, "critical");
  assert.equal(check(body, "containers"), undefined, "no container verdict without data");
  assert.ok(body.errors.length > 0);
  assert.notEqual(body.metrics.health.status, "healthy");
});

test("Unraid unreachable (fetch throws) is reported as unavailable", async () => {
  stubUnraid({
    UnraidInfo: new TypeError("fetch failed"),
    UnraidInfoFallback: new TypeError("fetch failed"),
    UnraidArray: new TypeError("fetch failed"),
    UnraidArrayStateOnly: new TypeError("fetch failed"),
    UnraidShares: new TypeError("fetch failed"),
    UnraidDocker: new TypeError("fetch failed"),
  });
  const { status, body } = await overview();
  assert.equal(status, 502);
  assert.equal(body.ok, false);
  assert.equal(check(body, "api")?.status, "critical");
});

test("HTTP 200 with null GraphQL roots and resolver errors is unavailable, not healthy", async () => {
  const nullRoot = (root: string) => ({ body: { data: { [root]: null }, errors: [{ message: `${root} resolver failed` }] } });
  stubUnraid({
    UnraidInfo: nullRoot("info"),
    UnraidInfoFallback: nullRoot("info"),
    UnraidArray: nullRoot("array"),
    UnraidArrayStateOnly: nullRoot("array"),
    UnraidShares: nullRoot("shares"),
    UnraidDocker: nullRoot("docker"),
  });
  const { status, body } = await overview();
  assert.equal(status, 502);
  assert.equal(body.ok, false);
  assert.equal(check(body, "api")?.status, "critical");
  assert.ok(body.errors.includes("docker resolver failed"));
});

test("a missing or null container list is unknown; an empty list is a real answer", async () => {
  const others = {
    UnraidInfo: { body: { data: { info: { os: { platform: "linux" } } } } },
    UnraidArray: { body: { data: { array: { state: "STARTED", disks: [] } } } },
    UnraidShares: { body: { data: { shares: [] } } },
  };
  for (const docker of [{ containers: null }, {}, null]) {
    stubUnraid({ ...others, UnraidDocker: { body: { data: { docker } } } });
    const { status, body } = await overview();
    assert.equal(status, 200, JSON.stringify(docker));
    assert.equal(check(body, "containers")?.status, "unknown", JSON.stringify(docker));
    assert.equal(check(body, "api")?.status, "degraded", JSON.stringify(docker));
  }
  stubUnraid({ ...others, UnraidDocker: { body: { data: { docker: { containers: [] } } } } });
  const { body } = await overview();
  assert.equal(check(body, "containers")?.status, "healthy");
  assert.equal(check(body, "containers")?.value, "0/0 running");
  assert.equal(check(body, "api")?.status, "healthy");
});

test("partial data: API degraded, and failed sections are unknown rather than healthy", async () => {
  stubUnraid({
    UnraidInfo: { body: { data: { info: { os: { platform: "linux" } } } } },
  });
  const { status, body } = await overview();
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(check(body, "api")?.status, "degraded");
  assert.equal(check(body, "containers")?.status, "unknown");
  assert.equal(check(body, "disks")?.status, "unknown");
  assert.notEqual(body.metrics.health.status, "healthy");
});

test("all queries answering keeps the API healthy", async () => {
  stubUnraid({
    UnraidInfo: { body: { data: { info: { os: { platform: "linux" } } } } },
    UnraidArray: { body: { data: { array: { state: "STARTED", disks: [{ name: "disk1", status: "DISK_OK", type: "DATA" }] } } } },
    UnraidShares: { body: { data: { shares: [] } } },
    UnraidDocker: { body: { data: { docker: { containers: [{ id: "a", state: "RUNNING" }] } } } },
  });
  const { status, body } = await overview();
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(check(body, "api")?.status, "healthy");
  assert.equal(check(body, "disks")?.status, "healthy");
  assert.equal(check(body, "containers")?.status, "healthy");
});

test("Unraid disk status names: only DISK_OK (and empty slots) count as healthy", async () => {
  const statuses = ["DISK_OK", "DISK_NP", "DISK_DSBL", "DISK_INVALID", "DISK_EMULATED", "DISK_NP_MISSING", "DISK_WRONG", "DISK_NP_DSBL"];
  stubUnraid({
    UnraidInfo: { body: { data: { info: { os: { platform: "linux" } } } } },
    UnraidArray: {
      body: { data: { array: { state: "STARTED", disks: statuses.map((status, i) => ({ name: `disk${i}`, status, type: "DATA" })) } } },
    },
    UnraidShares: { body: { data: { shares: [] } } },
    UnraidDocker: { body: { data: { docker: { containers: [] } } } },
  });
  const { body } = await overview();
  assert.equal(body.metrics.storage.diskCount, statuses.length);
  assert.equal(body.metrics.storage.healthyDiskCount, 2);
  assert.equal(body.metrics.storage.warningDiskCount, 6);
  assert.equal(check(body, "disks")?.status, "degraded");
});
