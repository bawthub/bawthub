// TASK-2211: a recreated container (new id, same name and image) carries its
// old row's settings over and the old row goes away, so it isn't listed twice.
// Prisma, the config resolver and the Unraid query are fake; no network or DB.
import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";

type Row = {
  id: string;
  containerId: string;
  name: string;
  image: string;
  state: string;
  status: string;
  source: string;
  customUrl: string | null;
  customIconUrl: string | null;
  visible: boolean;
  sortOrder: number;
  groupId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const rows: Row[] = [];
let remote: Array<Record<string, unknown>> = [];
let app: Hono<AppEnv>;

function row(partial: Partial<Row> & Pick<Row, "containerId" | "name" | "image">): Row {
  return {
    id: `row-${partial.containerId}`,
    state: "RUNNING",
    status: "",
    source: "unraid",
    customUrl: null,
    customIconUrl: null,
    visible: true,
    sortOrder: rows.length + 1,
    groupId: null,
    createdAt: new Date(Date.UTC(2026, 0, rows.length + 1)),
    updatedAt: new Date(Date.UTC(2026, 0, rows.length + 1)),
    ...partial,
  };
}

function matches(item: Row, where: Record<string, unknown> = {}): boolean {
  for (const [key, condition] of Object.entries(where)) {
    const value = (item as Record<string, unknown>)[key];
    if (condition && typeof condition === "object" && !Array.isArray(condition)) {
      const c = condition as { in?: unknown[]; notIn?: unknown[] };
      if (c.in && !c.in.includes(value)) return false;
      if (c.notIn && c.notIn.includes(value)) return false;
    } else if (value !== condition) return false;
  }
  return true;
}

before(async () => {
  const shared = await import("./docker-unraid-shared");
  mock.module("./docker-unraid-shared", {
    namedExports: { ...shared, loadIconFetcher: async () => null },
  });
  mock.module("../lib/unraidConfig", {
    namedExports: {
      DEFAULT_UNRAID_URL: "http://unraid.test",
      UNRAID_NOT_CONFIGURED: "Unraid is not configured",
      resolveUnraidConfig: async () => ({ url: "http://unraid.test", apiKey: "k".repeat(16) }),
    },
  });
  mock.module("../lib/unraidGraphql", {
    namedExports: {
      runUnraidQuery: async () => ({ ok: true, status: 200, payload: { data: { docker: { containers: remote } } } }),
    },
  });
  mock.module("../lib/prisma", {
    namedExports: {
      prisma: {
        unraidContainer: {
          findMany: async ({ where }: { where?: Record<string, unknown> } = {}) =>
            rows.filter((item) => matches(item, where)).sort((a, b) => a.sortOrder - b.sortOrder),
          upsert: async ({ where, create, update }: { where: { containerId: string }; create: Row; update: Partial<Row> }) => {
            const found = rows.find((item) => item.containerId === where.containerId);
            if (found) Object.assign(found, update);
            // The route's create data omits these; default them like Prisma would.
            else rows.push({ ...create, id: create.id ?? `row-${create.containerId}`, createdAt: create.createdAt ?? new Date(), updatedAt: create.updatedAt ?? new Date() });
            return found ?? create;
          },
          updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<Row> }) => {
            const hit = rows.filter((item) => matches(item, where));
            for (const item of hit) Object.assign(item, data);
            return { count: hit.length };
          },
          deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
            const before = rows.length;
            for (let i = rows.length - 1; i >= 0; i -= 1) if (matches(rows[i], where)) rows.splice(i, 1);
            return { count: before - rows.length };
          },
        },
      },
    },
  });
  const { registerUnraidContainerRoutes } = await import("./unraid-containers");
  app = new Hono<AppEnv>();
  registerUnraidContainerRoutes(app);
});

test("a recreated container replaces its old rows instead of being listed twice", async () => {
  rows.length = 0;
  // The previous incarnation, with the user's settings, plus an older stale copy.
  rows.push(row({ containerId: "old-1", name: "seerr", image: "ghcr.io/x/seerr", customUrl: "https://seerr.lan", sortOrder: 3 }));
  rows.push(row({ containerId: "old-0", name: "seerr", image: "ghcr.io/x/seerr", state: "REMOVED", sortOrder: 7 }));
  // A container that really is gone keeps its REMOVED row.
  rows.push(row({ containerId: "gone", name: "retired", image: "x/retired", sortOrder: 4 }));
  remote = [{ id: "new-2", names: ["/seerr"], image: "ghcr.io/x/seerr", state: "RUNNING", status: "Up" }];

  const response = await app.request("/api/unraid/containers", { method: "POST" });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { containers: Row[] };

  const seerr = rows.filter((item) => item.name === "seerr");
  assert.deepEqual(seerr.map((item) => item.containerId), ["new-2"], "only the live container's row remains");
  assert.equal(seerr[0].customUrl, "https://seerr.lan", "settings carried over");
  assert.equal(rows.find((item) => item.containerId === "gone")?.state, "REMOVED");
  assert.equal(body.containers.filter((item) => item.name === "seerr").length, 1);
});

test("all old rows REMOVED: settings come from the newest incarnation, not the first in display order", async () => {
  rows.length = 0;
  // Display order puts the oldest copy first; creation order says otherwise.
  rows.push(row({
    containerId: "old-a", name: "seerr", image: "ghcr.io/x/seerr", state: "REMOVED",
    customUrl: "https://old.example", visible: true, sortOrder: 3,
    createdAt: new Date("2026-01-01T00:00:00Z"), updatedAt: new Date("2026-01-02T00:00:00Z"),
  }));
  rows.push(row({
    containerId: "old-b", name: "seerr", image: "ghcr.io/x/seerr", state: "REMOVED",
    customUrl: "https://current.example", visible: false, sortOrder: 7,
    createdAt: new Date("2026-06-01T00:00:00Z"), updatedAt: new Date("2026-06-02T00:00:00Z"),
  }));
  remote = [{ id: "new-c", names: ["/seerr"], image: "ghcr.io/x/seerr", state: "RUNNING", status: "Up" }];

  const response = await app.request("/api/unraid/containers", { method: "POST" });
  assert.equal(response.status, 200);
  assert.deepEqual(rows.map((item) => item.containerId), ["new-c"]);
  assert.equal(rows[0].customUrl, "https://current.example");
  assert.equal(rows[0].visible, false);
  assert.equal(rows[0].sortOrder, 7);
});

test("a row not yet REMOVED is preferred over a newer-created REMOVED copy", async () => {
  rows.length = 0;
  rows.push(row({
    containerId: "old-live", name: "seerr", image: "ghcr.io/x/seerr", state: "EXITED",
    customUrl: "https://live.example", sortOrder: 9, createdAt: new Date("2026-01-01T00:00:00Z"),
  }));
  rows.push(row({
    containerId: "old-gone", name: "seerr", image: "ghcr.io/x/seerr", state: "REMOVED",
    customUrl: "https://gone.example", sortOrder: 1, createdAt: new Date("2026-06-01T00:00:00Z"),
  }));
  remote = [{ id: "new-c", names: ["/seerr"], image: "ghcr.io/x/seerr", state: "RUNNING", status: "Up" }];

  await app.request("/api/unraid/containers", { method: "POST" });
  assert.deepEqual(rows.map((item) => item.containerId), ["new-c"]);
  assert.equal(rows[0].customUrl, "https://live.example");
});

test("a renamed container's stale copies under the custom name are also removed", async () => {
  rows.length = 0;
  rows.push(row({ containerId: "old-1", name: "Requests", image: "ghcr.io/x/seerr", sortOrder: 1 }));
  rows.push(row({ containerId: "new-2", name: "Requests", image: "ghcr.io/x/seerr", sortOrder: 1 }));
  remote = [{ id: "new-2", names: ["/seerr"], image: "ghcr.io/x/seerr", state: "RUNNING", status: "Up" }];

  const response = await app.request("/api/unraid/containers", { method: "POST" });
  assert.equal(response.status, 200);
  assert.deepEqual(rows.map((item) => item.containerId), ["new-2"]);
});
