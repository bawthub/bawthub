import assert from "node:assert/strict";
import test from "node:test";
import { assertFrontendOwnership } from "./tenant-db-init.mjs";

test("empty app and frontend databases are safe", () => {
  assert.doesNotThrow(() => assertFrontendOwnership([], []));
});

test("a migrated frontend can be restarted without rewriting its data", () => {
  assert.doesNotThrow(() => assertFrontendOwnership(["sessions", "bots"], ["_prisma_migrations", "AgentTask", "SlashCommand", "_TaskDependencies"]));
});

test("mixed app/frontend database is refused before migration", () => {
  assert.throws(() => assertFrontendOwnership(["sessions", "AgentTask"], []), /shared-DB tenants.*TASK-1127/);
});

test("an old db-push frontend requires explicit baselining", () => {
  assert.throws(() => assertFrontendOwnership([], ["SlashCommand"]), /no Prisma migration history/);
});

test("unmanaged tables in frontend DB are refused even with migration history", () => {
  assert.throws(() => assertFrontendOwnership([], ["_prisma_migrations", "sessions"]), /unmanaged tables/);
});
