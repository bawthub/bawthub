import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanTokenName, hashPersonalToken, listPersonalTokens, mintPersonalToken, resolvePersonalToken, revokePersonalToken } from "./personalTokens";
import { introspectMcpToken } from "./mcpIntrospect";

type Row = { id: string; userId: string; name: string; tokenHash: string; createdAt: Date; lastUsedAt: Date | null; revokedAt: Date | null };

function fakeDb() {
  const rows: Row[] = [];
  const db = {
    authPersonalToken: {
      create: async ({ data }: { data: Omit<Row, "createdAt" | "lastUsedAt" | "revokedAt"> }) => {
        rows.push({ ...data, createdAt: new Date(), lastUsedAt: null, revokedAt: null });
      },
      findMany: async ({ where }: { where: { userId: string } }) => rows.filter((r) => r.userId === where.userId && !r.revokedAt),
      findUnique: async ({ where }: { where: { tokenHash: string } }) => rows.find((r) => r.tokenHash === where.tokenHash) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => Object.assign(rows.find((r) => r.id === where.id)!, data),
      updateMany: async ({ where, data }: { where: { id: string; userId: string }; data: Partial<Row> }) => {
        const hit = rows.filter((r) => r.id === where.id && r.userId === where.userId && !r.revokedAt);
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      },
    },
    authUser: {
      findUnique: async ({ where }: { where: { id: string } }) => (where.id === "u1" ? { entityId: "sample-user", banned: false } : null),
    },
  };
  return { rows, db: db as never };
}

test("mint stores only the hash and resolves until revoked", async () => {
  const { rows, db } = fakeDb();
  const { id, token } = await mintPersonalToken(db, "u1", "Laptop");
  assert.match(token, /^bhpat_[A-Za-z0-9_-]{43}$/);
  assert.equal(rows[0].tokenHash, hashPersonalToken(token));
  assert.ok(!JSON.stringify(rows).includes(token));
  assert.deepEqual(await resolvePersonalToken(db, token), { id, userId: "u1" });
  assert.ok(rows[0].lastUsedAt);
  assert.equal((await listPersonalTokens(db, "u1")).length, 1);
  assert.equal(await revokePersonalToken(db, "someone-else", id), false);
  assert.equal(await revokePersonalToken(db, "u1", id), true);
  assert.equal(await resolvePersonalToken(db, token), null);
  assert.equal((await listPersonalTokens(db, "u1")).length, 0);
});

test("introspection admits a live personal token as its user for this deployment's resource", async () => {
  const { db } = fakeDb();
  const { id, token } = await mintPersonalToken(db, "u1", "Laptop");
  const auth = {} as never; // the OAuth provider is never consulted for a personal token
  const seen = await introspectMcpToken(auth, db, ["https://mcp.example.test/mcp/"], token);
  assert.equal(seen.active, true);
  if (!seen.active) return;
  assert.equal(seen.entityId, "sample-user");
  assert.equal(seen.clientId, `personal-token:${id}`);
  assert.equal(seen.resource, "https://mcp.example.test/mcp");
  assert.ok(seen.exp > Date.now() / 1000 && seen.exp <= Date.now() / 1000 + 60);
  assert.deepEqual(await introspectMcpToken(auth, db, ["https://mcp.example.test/mcp"], "bhpat_unknown"), { active: false });
  await revokePersonalToken(db, "u1", id);
  assert.deepEqual(await introspectMcpToken(auth, db, ["https://mcp.example.test/mcp"], token), { active: false });
});

test("token names are trimmed and bounded", () => {
  assert.equal(cleanTokenName("  Claude   Code "), "Claude Code");
  assert.equal(cleanTokenName(""), null);
  assert.equal(cleanTokenName("x".repeat(81)), null);
});
