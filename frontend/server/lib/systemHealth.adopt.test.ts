import assert from "node:assert/strict";
import { before, test } from "node:test";
import type { Prisma } from "@prisma/client";

/**
 * TASK-2327 review: the TTS sleep link must not change the shipped voice.tts
 * seed shape, or a tenant still holding the untouched prior host default
 * (config {}) would keep a critical host-only TTS check after adoption.
 */

type FakeRow = {
  id: string; slug: string; name: string; group: string; kind: string; target: string;
  config: unknown; enabled: boolean; critical: boolean; position: number; createdAt: Date; updatedAt: Date;
};

const at = new Date("2026-11-01T00:00:00Z");
const rows: FakeRow[] = [];
const deleted: string[] = [];
const updated: string[] = [];

const db = {
  healthCheck: {
    findMany: async ({ where }: { where: { slug: { in: string[] } } }) => rows.filter((r) => where.slug.in.includes(r.slug)),
    deleteMany: async ({ where }: { where: { id: string } }) => { deleted.push(where.id); return { count: 1 }; },
    updateMany: async ({ where }: { where: { id: string } }) => { updated.push(where.id); return { count: 1 }; },
  },
} as unknown as Prisma.TransactionClient;

let health: typeof import("./systemHealth");

before(async () => {
  health = await import("./systemHealth");
});

const row = (overrides: Partial<FakeRow>): FakeRow => ({
  id: "tts", slug: "voice.tts", name: "TTS", group: "Voice", kind: "service", target: "bawthub.tts",
  config: {}, enabled: true, critical: true, position: 0, createdAt: at, updatedAt: at, ...overrides,
});

test("a tenant's untouched prior host voice.tts default (config {}) is still adopted away", async () => {
  rows.splice(0, rows.length, row({}));
  deleted.length = 0;
  assert.equal(await health.adoptTenantDefaultHealthChecks(db, { TENANT_NAME: "acme" }), 1);
  assert.deepEqual(deleted, ["tts"]);
});

test("an operator-edited voice.tts row stays", async () => {
  rows.splice(0, rows.length, row({ updatedAt: new Date(at.getTime() + 1000) }));
  deleted.length = 0;
  updated.length = 0;
  assert.equal(await health.adoptTenantDefaultHealthChecks(db, { TENANT_NAME: "acme" }), 0);
  assert.deepEqual([deleted, updated], [[], []]);
});

test("the shipped voice.tts seed keeps its prior config shape", () => {
  const seed = health.DEFAULT_HEALTH_CHECKS.find((s) => s.slug === "voice.tts");
  assert.equal(seed?.config, undefined);
});
