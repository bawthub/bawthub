import assert from "node:assert/strict";
import test from "node:test";
import { unexpectedDrift } from "./check-tenant-migrations.mjs";

test("an in-sync schema only reports the unmodellable HNSW indexes", () => {
  const script = [
    "-- DropIndex",
    'DROP INDEX "AgentTask_embedding_hnsw";',
    "",
    "-- DropIndex",
    'DROP INDEX "AgentTask_responseEmbedding_hnsw";',
  ].join("\n");
  assert.deepEqual(unexpectedDrift(script), []);
});

test("a model added without a migration is drift", () => {
  const script = ['-- CreateTable', 'CREATE TABLE "HealthCheck" (', '    "id" TEXT NOT NULL', ");"].join("\n");
  assert.deepEqual(unexpectedDrift(script), ['CREATE TABLE "HealthCheck" (', '"id" TEXT NOT NULL', ");"]);
});

test("dropping any other index is still drift", () => {
  assert.deepEqual(unexpectedDrift('DROP INDEX "HealthCheck_slug_key";'), ['DROP INDEX "HealthCheck_slug_key";']);
});
