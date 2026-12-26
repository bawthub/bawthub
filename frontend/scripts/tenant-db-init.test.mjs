import assert from "node:assert/strict";
import test from "node:test";
import { assertFrontendOwnership, assertNoInterruptedMigration, incompatibleChanges, newerMigrations } from "./tenant-db-init.mjs";

test("empty app and frontend databases are safe", () => {
  assert.doesNotThrow(() => assertFrontendOwnership([], []));
});

test("a migrated frontend can be restarted without rewriting its data", () => {
  assert.doesNotThrow(() => assertFrontendOwnership(["sessions", "bots"], ["_prisma_migrations", "AgentTask", "SlashCommand", "_TaskDependencies"]));
});

test("mixed app/frontend database is refused before migration", () => {
  assert.throws(() => assertFrontendOwnership(["sessions", "AgentTask"], []), /need separate databases/);
});

test("an old db-push frontend requires explicit baselining", () => {
  assert.throws(() => assertFrontendOwnership([], ["SlashCommand"]), /no Prisma migration history/);
});

test("unmanaged tables in frontend DB are refused even with migration history", () => {
  assert.throws(() => assertFrontendOwnership([], ["_prisma_migrations", "sessions"]), /unmanaged tables/);
});

test("tables of removed models are accepted, so an old install can update", () => {
  assert.doesNotThrow(() => assertFrontendOwnership([], ["_prisma_migrations", "AgentTask", "GoogleTaskLink", "KeepImportSource"]));
});

test("a newer release's tables are accepted only when its migrations are recorded", () => {
  const newer = newerMigrations(["1_base", "2_future", "2_future"], ["1_base"]);
  assert.deepEqual(newer, ["2_future"]);
  assert.doesNotThrow(() => assertFrontendOwnership([], ["_prisma_migrations", "Future"], newer));
  assert.throws(() => assertFrontendOwnership([], ["_prisma_migrations", "Future"], newerMigrations(["1_base"], ["1_base"])), /unmanaged tables/);
  assert.throws(() => assertFrontendOwnership(["AgentTask"], ["_prisma_migrations", "Future"], newer), /separate databases/);
  assert.throws(() => assertFrontendOwnership([], ["Future"]), /unmanaged tables/);
});

test("an interrupted migration names the way out; a finished or rolled-back one doesn't stop anything", () => {
  const row = (name, applied, rolledBack = false) => ({ name, applied, rolledBack });
  assert.doesNotThrow(() => assertNoInterruptedMigration([row("1_base", true), row("2_next", false, true), row("2_next", true)]));
  assert.throws(() => assertNoInterruptedMigration([row("1_base", true), row("2_next", false)]), /did not finish \(2_next\).*Put back a copy of the databases/);
});

test("going back is refused for what a newer release removed or tightened, not for what it added", () => {
  const column = (name, extra = {}) => ({ name, type: "text", notNull: false, default: null, identity: "", generated: "", ...extra });
  const catalog = (tables, enums = { Color: ["RED"] }) => ({ enums,
    tables: Object.fromEntries(Object.entries(tables).map(([name, columns]) => [name, { columns }])) });
  const expected = catalog({ Task: [column("id", { notNull: true }), column("note")], Link: [column("id")] });
  const same = expected.tables.Task.columns;
  const Link = [column("id")];

  assert.deepEqual(incompatibleChanges(expected, catalog({
    Task: [...same, column("extra"), column("count", { notNull: true, default: "0" })], Link, Future: [column("id", { notNull: true })],
  }, { Color: ["RED", "BLUE"] })), []);
  assert.deepEqual(incompatibleChanges(expected, catalog({ Task: same })), ["table Link is gone"]);
  // One this version already runs without may be dropped by the next.
  assert.deepEqual(incompatibleChanges(catalog({ Task: same, AvatarClipVote: Link }), catalog({ Task: same })), []);
  assert.deepEqual(incompatibleChanges(expected, catalog({ Task: [same[0]], Link })), ["column Task.note is gone"]);
  assert.deepEqual(incompatibleChanges(expected, catalog({ Task: [same[0], column("note", { type: "integer" })], Link })), ["column Task.note changed type"]);
  assert.deepEqual(incompatibleChanges(expected, catalog({ Task: [same[0], column("note", { notNull: true })], Link })), ["column Task.note is now required"]);
  assert.deepEqual(incompatibleChanges(expected, catalog({ Task: [...same, column("owner", { notNull: true })], Link })), ["column Task.owner is now required"]);
  assert.deepEqual(incompatibleChanges(expected, catalog({ Task: same, Link }, {})), ["value Color.RED is gone"]);
});
