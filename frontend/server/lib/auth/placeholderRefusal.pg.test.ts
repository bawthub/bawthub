import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";
import { createAuthInstance, prismaDatabase, type AuthInstance } from "./instance";
import { ENROLL_SESSION_AGENT, mintShortSession } from "./browserCheck";
import { DEFAULT_AUTH_SETTINGS } from "./settings";
import { isPlaceholderVerificationError, withPlaceholderRefusal } from "./placeholderRefusal";

const ORIGIN = "https://hub.example.test";
let db: PgTestDatabase;
let prisma: PrismaClient;
let auth: AuthInstance;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("placeholder_refusal");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
  auth = createAuthInstance({
    baseURL: ORIGIN, secret: randomBytes(32).toString("base64"),
    settings: DEFAULT_AUTH_SETTINGS, database: prismaDatabase(prisma),
  });
});
after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});
beforeEach(async () => {
  if (skip) return;
  await db.raw.query('TRUNCATE "AuthUser" CASCADE');
  for (const [id, role, placeholder] of [
    ["owner", "admin", false], ["resident", "user", false], ["placeholder", "user", true],
  ] as const) await prisma.authUser.create({ data: {
    id, entityId: id, name: id, role,
    email: `${id}@${placeholder ? "unclaimed.invalid" : "example.test"}`,
    emailPlaceholder: placeholder,
  } });
});
async function cookie(id: string) {
  const minted = await mintShortSession(auth, id, new Date(Date.now() + 60_000), ENROLL_SESSION_AGENT);
  return minted.cookies.map((entry) => `${entry.name}=${entry.value}`).join("; ");
}
function update(userId: string, data: Record<string, unknown>, session = "", origin = ORIGIN) {
  return auth.handler(new Request(`${ORIGIN}/api/auth/admin/update-user`, {
    method: "POST", headers: { "content-type": "application/json", origin, cookie: session },
    body: JSON.stringify({ userId, data }),
  }));
}

test("admin placeholder verification returns a generic 400 and preserves the stored row", { skip }, async () => {
  const response = await update("placeholder", { emailVerified: true }, await cookie("owner"));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    code: "PLACEHOLDER_EMAIL_UNVERIFIED", message: "Placeholder email cannot be verified",
  });
  const row = await prisma.authUser.findUniqueOrThrow({ where: { id: "placeholder" } });
  assert.equal(row.emailPlaceholder, true);
  assert.equal(row.emailVerified, false);
});

test("anonymous, resident and cross-origin admin requests retain their refusals", { skip }, async () => {
  for (const [session, origin] of [
    ["", ORIGIN], [await cookie("resident"), ORIGIN], [await cookie("owner"), "https://other.example.test"],
  ]) {
    const response = await update("placeholder", { emailVerified: true }, session, origin);
    assert.ok(response.status === 401 || response.status === 403);
    assert.doesNotMatch(await response.text(), /PLACEHOLDER_EMAIL_UNVERIFIED|AuthUser_placeholder_unverified|Failing row/);
  }
  assert.equal((await prisma.authUser.findUniqueOrThrow({ where: { id: "placeholder" } })).emailVerified, false);
});

test("real email verification and internal atomic real-email promotion remain allowed", { skip }, async () => {
  const response = await update("resident", { emailVerified: true }, await cookie("owner"));
  assert.equal(response.status, 200);
  assert.equal((await prisma.authUser.findUniqueOrThrow({ where: { id: "resident" } })).emailVerified, true);
  const ctx = await auth.$context;
  await ctx.internalAdapter.updateUser("placeholder", {
    email: "claimed@example.test", emailPlaceholder: false, emailVerified: true,
  });
  const row = await prisma.authUser.findUniqueOrThrow({ where: { id: "placeholder" } });
  assert.equal(row.emailPlaceholder, false);
  assert.equal(row.emailVerified, true);
});

test("raw Prisma still enforces the CHECK; a real transaction adapter translates and rolls back", { skip }, async () => {
  await assert.rejects(prisma.authUser.update({
    where: { id: "placeholder" }, data: { emailVerified: true },
  }), isPlaceholderVerificationError);
  const ctx = await auth.$context;
  const adapter = withPlaceholderRefusal(prismaAdapter(prisma, {
    provider: "postgresql", transaction: true,
  })(ctx.options));
  await assert.rejects(adapter.transaction(async (tx) => {
    await tx.update({ model: "user", where: [{ field: "id", value: "resident" }], update: { name: "Rolled back" } });
    return tx.update({ model: "user", where: [{ field: "id", value: "placeholder" }], update: { emailVerified: true } });
  }), (error: unknown) => {
    assert.ok(error && typeof error === "object" && "status" in error && "body" in error);
    assert.equal(error.status, "BAD_REQUEST");
    assert.deepEqual(error.body, {
      code: "PLACEHOLDER_EMAIL_UNVERIFIED", message: "Placeholder email cannot be verified",
    });
    return true;
  });
  assert.equal((await prisma.authUser.findUniqueOrThrow({ where: { id: "resident" } })).name, "resident");
  assert.equal((await prisma.authUser.findUniqueOrThrow({ where: { id: "placeholder" } })).emailVerified, false);
});
