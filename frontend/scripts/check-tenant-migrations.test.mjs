import assert from "node:assert/strict";
import test from "node:test";
import { schemaDrift } from "./check-tenant-migrations.mjs";

test("an in-sync schema has no drift", () => {
  assert.deepEqual(schemaDrift("-- This is an empty migration.\n\n"), []);
});

test("a model added without a migration is drift", () => {
  const script = ['-- CreateTable', 'CREATE TABLE "HealthCheck" (', '    "id" TEXT NOT NULL', ");"].join("\n");
  assert.deepEqual(schemaDrift(script), ['CREATE TABLE "HealthCheck" (', '"id" TEXT NOT NULL', ");"]);
});

test("an index the schema does not have is drift", () => {
  assert.deepEqual(schemaDrift('-- DropIndex\nDROP INDEX "AgentTask_embedding_hnsw";'), ['DROP INDEX "AgentTask_embedding_hnsw";']);
});
