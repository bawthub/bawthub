// PostgreSQL upgrade/replay tests for TASK-700's real migration SQL.
// Each case uses a rollback-only transaction in an in-process PostgreSQL
// database (PGlite). No production database is contacted.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { closeMigrationDb, prepareMigrationDb, withMigrationDb } from "./migrationTestDb.js";

const migrationPath = new URL(
  "../../prisma/sql/2026_08_02_task_conversation_associations.sql",
  import.meta.url,
);
const migrationSqlPromise = readFile(migrationPath, "utf8");

async function applyMigration(db: PGlite): Promise<void> {
  await db.exec(await migrationSqlPromise);
}

// Initialize and apply the real SQL once before Node starts timing test cases.
await applyMigration(await prepareMigrationDb());
after(closeMigrationDb);

async function seedTask(db: PGlite, token: string): Promise<string> {
  const taskId = `task700-migration-${token}`;
  await db.query('INSERT INTO "AgentTask" ("id") VALUES ($1)', [taskId]);
  return taskId;
}

// Start from the deployed migration shape, then stage legacy/partially applied
// rows and execute the migration again to exercise its upgrade checks.
async function withExistingSchema(run: (db: PGlite, token: string) => Promise<void>): Promise<void> {
  await withMigrationDb(async (db) => {
    await run(db, randomUUID().replaceAll("-", ""));
  });
}

function uuidFrom(char: string): string {
  return `${char.repeat(8)}-${char.repeat(4)}-4${char.repeat(3)}-8${char.repeat(3)}-${char.repeat(12)}`;
}

test("migration normalizes uppercase legacy rows and matching replay succeeds", async () => {
  await withExistingSchema(async (client, token) => {
    const taskId = await seedTask(client, token);
    const suffix = token.slice(0, 8);
    const linkId = `migration-link-${suffix}`;
    const turnLinkId = `migration-turn-${suffix}`;
    const sessionUpper = uuidFrom("A");
    const sessionLower = sessionUpper.toLowerCase();
    const messageUpper = uuidFrom("B");
    const messageLower = messageUpper.toLowerCase();
    const turnUpper = `turn-${"C".repeat(32)}`;
    const turnLower = turnUpper.toLowerCase();

    await client.query(
      'INSERT INTO "AgentConversationIdentity" ("sessionId", "botId", "userId") VALUES ($1,$2,$3)',
      [sessionUpper, "loopy", "operator"],
    );
    await client.query(
      'INSERT INTO "AgentTaskSession" ("id","taskId","sessionId","botId","userId","source") VALUES ($1,$2,$3,$4,$5,$6)',
      [linkId, taskId, sessionUpper, "loopy", "operator", "AGENT"],
    );
    await client.query(
      'INSERT INTO "AgentTaskTurn" ("id","taskSessionId","triggerMessageId","turnId","source") VALUES ($1,$2,$3,$4,$5)',
      [turnLinkId, linkId, messageUpper, turnUpper, "AGENT"],
    );

    await applyMigration(client);
    const identity = await client.query<{ sessionId: string; botId: string; userId: string }>(
      'SELECT "sessionId","botId","userId" FROM "AgentConversationIdentity" WHERE "botId"=$1 AND "userId"=$2',
      ["loopy", "operator"],
    );
    const session = await client.query(
      'SELECT "sessionId" FROM "AgentTaskSession" WHERE "id"=$1',
      [linkId],
    );
    const turn = await client.query(
      'SELECT "triggerMessageId","turnId" FROM "AgentTaskTurn" WHERE "id"=$1',
      [turnLinkId],
    );
    assert.ok(identity.rows.some((row) => row.sessionId === sessionLower));
    assert.deepEqual(session.rows, [{ sessionId: sessionLower }]);
    assert.deepEqual(turn.rows, [{ triggerMessageId: messageLower, turnId: turnLower }]);

    // Matching normalized state is replay-safe in the same transaction.
    await applyMigration(client);
  });
});

test("migration aborts when an existing identity owner disagrees with a task session", async () => {
  await withExistingSchema(async (client, token) => {
    const taskId = await seedTask(client, token);
    const sessionId = uuidFrom("D");
    await client.query(
      'INSERT INTO "AgentConversationIdentity" ("sessionId","botId","userId") VALUES ($1,$2,$3)',
      [sessionId, "loopy", "operator"],
    );
    await client.query(
      'INSERT INTO "AgentTaskSession" ("id","taskId","sessionId","botId","userId","source") VALUES ($1,$2,$3,$4,$5,$6)',
      [`migration-link-${token.slice(0, 8)}`, taskId, sessionId, "snark", "operator", "AGENT"],
    );

    await assert.rejects(applyMigration(client), /owner conflicts with AgentTaskSession/);
  });
});

test("migration catches case-insensitive identity/session owner mismatch in partial schemas", async () => {
  await withExistingSchema(async (client, token) => {
    const taskId = await seedTask(client, token);
    const lower = uuidFrom("c");
    const upper = lower.toUpperCase();
    // Simulate a partially applied v2/v3 state before the identity FK existed.
    await client.query(
      'ALTER TABLE "AgentTaskSession" DROP CONSTRAINT "AgentTaskSession_sessionId_fkey"',
    );
    await client.query(
      'INSERT INTO "AgentConversationIdentity" ("sessionId","botId","userId") VALUES ($1,$2,$3)',
      [upper, "loopy", "operator"],
    );
    await client.query(
      'INSERT INTO "AgentTaskSession" ("id","taskId","sessionId","botId","userId","source") VALUES ($1,$2,$3,$4,$5,$6)',
      [`migration-link-${token.slice(0, 8)}`, taskId, lower, "snark", "operator", "AGENT"],
    );

    await assert.rejects(applyMigration(client), /owner conflicts with AgentTaskSession/);
  });
});

test("migration aborts normalized task-session collisions", async () => {
  await withExistingSchema(async (client, token) => {
    const taskId = await seedTask(client, token);
    const lower = uuidFrom("e");
    const upper = lower.toUpperCase();
    for (const sessionId of [lower, upper]) {
      await client.query(
        'INSERT INTO "AgentConversationIdentity" ("sessionId","botId","userId") VALUES ($1,$2,$3)',
        [sessionId, "loopy", "operator"],
      );
    }
    await client.query(
      'INSERT INTO "AgentTaskSession" ("id","taskId","sessionId","botId","userId","source") VALUES ($1,$2,$3,$4,$5,$6),($7,$2,$8,$4,$5,$6)',
      [`migration-link-a-${token.slice(0, 6)}`, taskId, lower, "loopy", "operator", "AGENT", `migration-link-b-${token.slice(0, 6)}`, upper],
    );

    await assert.rejects(applyMigration(client), /AgentTaskSession collision/);
  });
});

test("migration aborts normalized trigger-message collisions", async () => {
  await withExistingSchema(async (client, token) => {
    const taskId = await seedTask(client, token);
    const sessionId = uuidFrom("f");
    const linkId = `migration-link-${token.slice(0, 8)}`;
    await client.query(
      'INSERT INTO "AgentConversationIdentity" ("sessionId","botId","userId") VALUES ($1,$2,$3)',
      [sessionId, "loopy", "operator"],
    );
    await client.query(
      'INSERT INTO "AgentTaskSession" ("id","taskId","sessionId","botId","userId","source") VALUES ($1,$2,$3,$4,$5,$6)',
      [linkId, taskId, sessionId, "loopy", "operator", "AGENT"],
    );
    const lower = uuidFrom("a");
    const upper = lower.toUpperCase();
    await client.query(
      'INSERT INTO "AgentTaskTurn" ("id","taskSessionId","triggerMessageId","source") VALUES ($1,$2,$3,$4),($5,$2,$6,$4)',
      [`migration-turn-a-${token.slice(0, 6)}`, linkId, lower, "AGENT", `migration-turn-b-${token.slice(0, 6)}`, upper],
    );

    await assert.rejects(applyMigration(client), /AgentTaskTurn collision/);
  });
});

test("migration enforces one primary per task and preserves referenced identity", async () => {
  await withMigrationDb(async (db) => {
    await seedTask(db, "primary");
    const first = uuidFrom("a");
    const second = uuidFrom("b");
    for (const sessionId of [first, second]) {
      await db.query(
        'INSERT INTO "AgentConversationIdentity" ("sessionId","botId","userId") VALUES ($1,$2,$3)',
        [sessionId, "loopy", "operator"],
      );
    }
    await db.query(
      'INSERT INTO "AgentTaskSession" ("id","taskId","sessionId","botId","userId","source","isPrimary") VALUES ($1,$2,$3,$4,$5,$6,true)',
      ["primary-a", "task700-migration-primary", first, "loopy", "operator", "AGENT"],
    );
    await db.query("SAVEPOINT primary_conflict");
    await assert.rejects(
      db.query(
        'INSERT INTO "AgentTaskSession" ("id","taskId","sessionId","botId","userId","source","isPrimary") VALUES ($1,$2,$3,$4,$5,$6,true)',
        ["primary-b", "task700-migration-primary", second, "loopy", "operator", "AGENT"],
      ),
      /duplicate key/,
    );
    await db.query("ROLLBACK TO SAVEPOINT primary_conflict");
    await assert.rejects(
      db.query('DELETE FROM "AgentConversationIdentity" WHERE "sessionId"=$1', [first]),
      /foreign key constraint/,
    );
  });
});
