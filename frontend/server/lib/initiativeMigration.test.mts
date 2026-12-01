import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { closeMigrationDb, prepareMigrationDb, withMigrationDb } from "./migrationTestDb.js";

const migrationSql = readFile(
  new URL("../../prisma/sql/2026_09_20_agent_initiative_state.sql", import.meta.url),
  "utf8",
);

// Initialize and apply the real SQL once before Node starts timing test cases.
await (await prepareMigrationDb()).exec(await migrationSql);
after(closeMigrationDb);

test("initiative migration replays and enforces one state row plus event dedupe", async () => {
  await withMigrationDb(async (client) => {
    const token = randomUUID().replaceAll("-", "");
    const taskId = `task892-migration-${token}`;
    await client.query('INSERT INTO "AgentTask" ("id") VALUES ($1)', [taskId]);
    // The setup applied this SQL once; replay it against the existing schema.
    await client.exec(await migrationSql);

    await client.query(
      'INSERT INTO "AgentInitiativeState" ("taskId","mandateVersion","objective","acceptanceCriteria","currentTaskRef","nextAction") VALUES ($1,$2,$3,$4,$5,$6)',
      [taskId, "v1", "objective", "acceptance", "TASK-892", "next"],
    );
    await client.query("SAVEPOINT duplicate_state");
    await assert.rejects(
      client.query(
        'INSERT INTO "AgentInitiativeState" ("taskId","mandateVersion","objective","acceptanceCriteria","currentTaskRef","nextAction") VALUES ($1,$2,$3,$4,$5,$6)',
        [taskId, "v1", "other", "acceptance", "TASK-892", "next"],
      ),
      /duplicate key/,
    );
    await client.query("ROLLBACK TO SAVEPOINT duplicate_state");

    const event = [
      `event-${token}`,
      taskId,
      `run-${token}`,
      0,
      "operation.intent",
      "stable-op-key",
    ];
    await client.query(
      'INSERT INTO "AgentInitiativeEvent" ("id","taskId","runId","generation","kind","operationKey") VALUES ($1,$2,$3,$4,$5,$6)',
      event,
    );
    await client.query("SAVEPOINT duplicate_event");
    await assert.rejects(
      client.query(
        'INSERT INTO "AgentInitiativeEvent" ("id","taskId","runId","generation","kind","operationKey") VALUES ($1,$2,$3,$4,$5,$6)',
        [`event-duplicate-${token}`, ...event.slice(1)],
      ),
      /duplicate key/,
    );
    await client.query("ROLLBACK TO SAVEPOINT duplicate_event");
  });
});
