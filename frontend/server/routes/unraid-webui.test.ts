import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";

let networkSettings: unknown;
let webUiUrl: string | null;
let template = "http://[IP]:[PORT:8080]";
let unraidUrl = "http://unraid.test";
let app: Hono<AppEnv>;
before(async () => {
  const shared = await import("./docker-unraid-shared");
  mock.module("./docker-unraid-shared", { namedExports: { ...shared, loadIconFetcher: async () => null } });
  mock.module("../lib/unraidConfig", { namedExports: {
    UNRAID_NOT_CONFIGURED: "Unraid not configured",
    resolveUnraidConfig: async () => ({ url: unraidUrl, apiKey: "fixture" }),
  } });
  mock.module("../lib/unraidGraphql", { namedExports: {
    runUnraidQuery: async () => ({ ok: true, payload: { data: { docker: { containers: [{
      id: "fixture", names: ["/fixture"], image: "fixture", networkSettings,
      labels: { "net.unraid.docker.webui": template },
      ports: [{ privatePort: 8080, publicPort: 18080 }],
    }] } } } }),
  } });
  mock.module("../lib/prisma", { namedExports: { prisma: { unraidContainer: {
    findMany: async () => [],
    upsert: async ({ create }: { create: { webUiUrl: string | null } }) => { webUiUrl = create.webUiUrl; return {}; },
    updateMany: async () => ({ count: 0 }),
    deleteMany: async () => ({ count: 0 }),
  } } } });
  const { registerUnraidContainerRoutes } = await import("./unraid-containers");
  app = new Hono<AppEnv>();
  registerUnraidContainerRoutes(app);
});
after(() => mock.restoreAll());

for (const [name, network, expected] of [
  ["LAN br0", { br0: { IPAMConfig: { IPv4Address: "192.0.2.4" } } }, "http://192.0.2.4:8080"],
  ["LAN VLAN", { "br0.10": { IPAddress: "192.0.2.5" } }, "http://192.0.2.5:8080"],
  ["default bridge", { bridge: { IPAddress: "172.17.0.2" } }, "http://unraid.test:18080"],
  ["custom bridge", { fixturebridge: { IPAddress: "172.27.0.5" } }, "http://unraid.test:18080"],
  ["similarly named custom bridge", { br01: { IPAddress: "172.27.0.6" } }, "http://unraid.test:18080"],
  ["mixed networks", { fixturebridge: { IPAddress: "172.27.0.5" }, br0: { IPAddress: "192.0.2.4" } }, "http://192.0.2.4:8080"],
] as const) {
  test(`${name} web UI uses reachable IP and matching private or public port`, async () => {
    template = "http://[IP]:[PORT:8080]";
    networkSettings = { Networks: network };
    assert.equal((await app.request("/api/unraid/containers", { method: "POST" })).status, 200);
    assert.equal(webUiUrl, expected);
  });
}

test("LAN IP also uses the private port for the unqualified PORT token", async () => {
  template = "http://[IP]:[PORT]";
  networkSettings = { Networks: { br0: { IPAddress: "192.0.2.4" } } };
  assert.equal((await app.request("/api/unraid/containers", { method: "POST" })).status, 200);
  assert.equal(webUiUrl, "http://192.0.2.4:8080");
});

test("missing host falls back to container IP and private port, then localhost", async () => {
  unraidUrl = "not a URL";
  template = "http://[IP]:[PORT:8080]";
  networkSettings = { Networks: { fixturebridge: { IPAddress: "172.27.0.5" } } };
  assert.equal((await app.request("/api/unraid/containers", { method: "POST" })).status, 200);
  assert.equal(webUiUrl, "http://172.27.0.5:8080");
  networkSettings = null;
  assert.equal((await app.request("/api/unraid/containers", { method: "POST" })).status, 200);
  assert.equal(webUiUrl, "http://localhost:18080");
});
