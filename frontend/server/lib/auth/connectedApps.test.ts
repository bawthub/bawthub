// TASK-2426: revoking a connected app removes its consent and both token
// kinds, scoped to that user and client, in one transaction.
import assert from "node:assert/strict";
import test from "node:test";
import { listConnectedApps, revokeConnectedApp } from "./connectedApps";

function fakeDb(counts: [number, number, number]) {
  const calls: Record<string, unknown[]> = { consent: [], access: [], refresh: [], tx: [] };
  const del = (key: string, count: number) => (args: unknown) => (calls[key].push(args), { count });
  const db = {
    authOAuthConsent: {
      deleteMany: del("consent", counts[0]),
      findMany: async (args: unknown) => {
        calls.find = [args];
        return [{ clientId: "c1", client: { name: "Claude Code" }, scopes: ["mcp"], createdAt: new Date("2026-11-18T10:00:00Z") }];
      },
    },
    authOAuthAccessToken: { deleteMany: del("access", counts[1]) },
    authOAuthRefreshToken: { deleteMany: del("refresh", counts[2]) },
    $transaction: async (ops: unknown[]) => (calls.tx.push(ops), ops),
  };
  return { db: db as never, calls };
}

test("revokes consent and both token kinds for that user and client only", async () => {
  const { db, calls } = fakeDb([1, 2, 1]);
  assert.equal(await revokeConnectedApp(db, "u1", "c1"), true);
  const where = { where: { userId: "u1", clientId: "c1" } };
  assert.deepEqual(calls.consent, [where]);
  assert.deepEqual(calls.access, [where]);
  assert.deepEqual(calls.refresh, [where]);
  assert.equal(calls.tx.length, 1);
});

test("reports nothing to revoke", async () => {
  assert.equal(await revokeConnectedApp(fakeDb([0, 0, 0]).db, "u1", "c9"), false);
});

test("lists the user's consents with client names", async () => {
  const { db, calls } = fakeDb([0, 0, 0]);
  assert.deepEqual(await listConnectedApps(db, "u1"), [
    { clientId: "c1", name: "Claude Code", scopes: ["mcp"], connectedAt: "2026-11-18T10:00:00.000Z" },
  ]);
  assert.deepEqual((calls.find[0] as { where: unknown }).where, { userId: "u1" });
});
