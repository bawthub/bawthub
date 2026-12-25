// TASK-1467 slice 2: first-run owner setup against real PostgreSQL, the real
// Prisma client and Better Auth's Prisma adapter (which also proves the
// Auth* model mapping). Concurrent boots print one code, concurrent claims
// make exactly one owner, a crash at any provisioning step resumes with the
// same code, and the operator reset covers each state.
// Needs TENANT_PG_TEST_URL on a THROWAWAY cluster (pgTestDatabase.ts).
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";
import type * as Bootstrap from "./bootstrap";
import type { AuthRuntime } from "./runtime";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let runtime: AuthRuntime;
let B: typeof Bootstrap;

const ORIGIN = "https://bawthub.example.test";
const CLAIM = { code: "", name: "Ada Owner", email: "ada@example.test", password: "correct horse battery" };

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1467");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
  B = await import("./bootstrap");
  const { createAuthRuntime } = await import("./runtime");
  const { prismaDatabase } = await import("./instance");
  const { DEFAULT_AUTH_SETTINGS } = await import("./settings");
  runtime = createAuthRuntime({
    deployment: { sessions: true, baseURL: ORIGIN },
    secret: async () => "q".repeat(43),
    settings: async () => DEFAULT_AUTH_SETTINGS,
    database: () => prismaDatabase(prisma),
    peer: () => "203.0.113.9",
  });
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  await db!.raw.query(`TRUNCATE "AuthBootstrap", "AuthSession", "AuthAccount", "AuthPasskey", "AuthUser" CASCADE`);
});

interface Harness {
  deps: Bootstrap.BootstrapDeps;
  profiles: Map<string, { name: string; email: string }>;
  /** Owner ids llm-bawt was told, in order. */
  owners: string[];
  logs: string[];
  failOwner: { next: number };
  failProfiles: { next: number };
  failCreate: { next: number };
}

let codeSeq = 0;
function harness(): Harness {
  const profiles = new Map<string, { name: string; email: string }>();
  const owners: string[] = [];
  const logs: string[] = [];
  const failOwner = { next: 0 };
  const failProfiles = { next: 0 };
  const failCreate = { next: 0 };
  const deps: Bootstrap.BootstrapDeps = {
    db: prisma,
    profiles: {
      async upsert(id, name, email) {
        if (failProfiles.next > 0) { failProfiles.next--; throw new Error("llm-bawt down"); }
        profiles.set(id, { name, email });
      },
      async recordOwner(id) {
        if (failOwner.next > 0) { failOwner.next--; throw new Error("llm-bawt down"); }
        owners.push(id);
      },
    },
    directory: {
      has: async (id) => id === "existing" || profiles.has(id),
      exists: async (id) => id === "existing" || profiles.has(id),
      invalidate: () => {},
    },
    async createOwner({ entityId, name, email, password }) {
      if (failCreate.next > 0) { failCreate.next--; throw new Error("crashed creating the owner"); }
      const auth = await runtime.getAuth();
      await auth.api.createUser({ body: { email, password, name, role: "admin", data: { entityId } } });
    },
    newCode: () => `CODE-${String(++codeSeq).padStart(4, "0")}`,
    log: (m) => logs.push(m),
  };
  return { deps, profiles, owners, logs, failOwner, failProfiles, failCreate };
}

async function bootRow() {
  const { rows } = await db!.raw.query(`SELECT state::text AS state, "codeHash", "entityId" FROM "AuthBootstrap" WHERE id = 'owner'`);
  return rows[0] as { state: string; codeHash: string | null; entityId: string | null } | undefined;
}

async function count(table: string) {
  const { rows } = await db!.raw.query(`SELECT count(*)::int AS n FROM "${table}"`);
  return rows[0].n as number;
}

async function signIn(email: string, password: string) {
  const auth = await runtime.getAuth();
  const res = await auth.handler(new Request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  }));
  return res.status;
}

test("concurrent boots insert one row and exactly one process prints a code", { skip }, async () => {
  const h = harness();
  const results = await Promise.all(Array.from({ length: 6 }, () => B.bootOwnerSetup(h.deps)));
  const printed = results.filter((r) => r.printed);
  assert.equal(printed.length, 1);
  assert.equal((await bootRow())?.codeHash, B.hashSetupCode(printed[0].printed!));
  assert.equal(h.logs.filter((l) => l.includes("Setup code")).length, 1);
});

test("a reboot while pending rotates the code; the old code is refused", { skip }, async () => {
  const h = harness();
  const first = (await B.bootOwnerSetup(h.deps)).printed!;
  const second = (await B.bootOwnerSetup(h.deps)).printed!;
  assert.notEqual(first, second);
  await assert.rejects(B.claimOwner(h.deps, { ...CLAIM, code: first }), (e: Bootstrap.SetupError) => e.status === 403);
  await assert.rejects(B.claimOwner(h.deps, { ...CLAIM, code: "NOPE-NOPE" }), (e: Bootstrap.SetupError) => e.status === 403);
  // Typed loosely (case, spaces) the current code still works.
  const { entityId } = await B.claimOwner(h.deps, { ...CLAIM, code: ` ${second.toLowerCase().replace(/-/g, " ")} ` });
  assert.equal(entityId, "ada-owner");
});

test("a claim before boot reached the database says setup isn't ready, and boot retries until it does", { skip }, async () => {
  const h = harness();
  const notReady = (e: Bootstrap.SetupError) => e.status === 503 && e.code === "setup_not_ready";
  await assert.rejects(B.claimOwner(h.deps, { ...CLAIM, code: "ANY-CODE" }), notReady);
  let failures = 2;
  const table = h.deps.db.authBootstrap;
  const down = { ...h.deps, db: { ...h.deps.db, authBootstrap: {
    createMany: table.createMany.bind(table),
    findUnique: async (args: never) => {
      if (failures > 0) { failures -= 1; throw new Error("connection refused"); }
      return table.findUnique(args);
    },
  } } as unknown as typeof h.deps.db };
  const waits: number[] = [];
  const { printed } = await B.prepareOwnerSetup(down, async (ms) => { waits.push(ms); });
  assert.deepEqual(waits, [2_000, 4_000]);
  assert.equal(h.logs.filter((l) => l.includes("can't reach the database")).length, 1);
  assert.equal((await B.claimOwner(h.deps, { ...CLAIM, code: printed! })).entityId, "ada-owner");
});

test("concurrent claims with the code make exactly one owner, profile and AuthUser", { skip }, async () => {
  const h = harness();
  const code = (await B.bootOwnerSetup(h.deps)).printed!;
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => B.claimOwner(h.deps, { ...CLAIM, code })));
  const ok = results.filter((r): r is PromiseFulfilledResult<{ entityId: string }> => r.status === "fulfilled");
  assert.ok(ok.length >= 1);
  assert.deepEqual([...new Set(ok.map((r) => r.value.entityId))], ["ada-owner"]);
  for (const r of results) {
    if (r.status === "rejected") assert.equal((r.reason as Bootstrap.SetupError).status, 409, String(r.reason));
  }
  assert.equal(await count("AuthUser"), 1);
  assert.deepEqual([...h.profiles.keys()], ["ada-owner"]);
  const { rows } = await db!.raw.query(`SELECT "entityId", role, email FROM "AuthUser"`);
  assert.deepEqual(rows[0], { entityId: "ada-owner", role: "admin", email: "ada@example.test" });
  assert.deepEqual(await bootRow(), { state: "done", codeHash: null, entityId: "ada-owner" });
  assert.equal(await signIn("ada@example.test", CLAIM.password), 200);
  // Done is final: the code, a retry and a new boot change nothing.
  await assert.rejects(B.claimOwner(h.deps, { ...CLAIM, code }), (e: Bootstrap.SetupError) => e.status === 409);
  assert.deepEqual(await B.bootOwnerSetup(h.deps), { state: "done", printed: null });
});

test("the entityId avoids existing user profiles", { skip }, async () => {
  const h = harness();
  const code = (await B.bootOwnerSetup(h.deps)).printed!;
  assert.equal((await B.claimOwner(h.deps, { ...CLAIM, name: "Existing", code })).entityId, "existing-2");
});

test("a configured owner id binds the existing profile; the code is still required", { skip }, async () => {
  const h = harness();
  const deps = { ...h.deps, ownerEntityId: "existing" };
  const code = (await B.bootOwnerSetup(deps)).printed!;
  await assert.rejects(B.claimOwner(deps, { ...CLAIM, code: "WRONG" }), (e: Bootstrap.SetupError) => e.status === 403);
  assert.equal((await B.claimOwner(deps, { ...CLAIM, code })).entityId, "existing");
  assert.equal((await bootRow())?.entityId, "existing");
  assert.equal(h.profiles.has("existing"), false, "the bound profile's details are not overwritten from the claim");
  await assert.rejects(B.claimOwner(deps, { ...CLAIM, code }), (e: Bootstrap.SetupError) => e.code === "setup_done");
});

test("a configured owner id must name an existing, unclaimed, well-formed profile", { skip }, async () => {
  const h = harness();
  const missing = { ...h.deps, ownerEntityId: "nobody" };
  const code = (await B.bootOwnerSetup(missing)).printed!;
  await assert.rejects(B.claimOwner(missing, { ...CLAIM, code }), (e: Bootstrap.SetupError) => e.code === "owner_profile_missing");
  await assert.rejects(B.claimOwner({ ...h.deps, ownerEntityId: "Bad Id!" }, { ...CLAIM, code }), (e: Bootstrap.SetupError) => e.code === "owner_id_invalid");
  await assert.rejects(B.claimOwner({ ...h.deps, ownerEntityId: "browser-check" }, { ...CLAIM, code }), (e: Bootstrap.SetupError) => e.code === "owner_id_invalid");
  assert.equal((await bootRow())?.state, "pending");
  assert.equal(await count("AuthUser"), 0);
});

test("the owner never gets the reserved browser-check id", { skip }, async () => {
  const h = harness();
  const code = (await B.bootOwnerSetup(h.deps)).printed!;
  assert.equal((await B.claimOwner(h.deps, { ...CLAIM, name: "Browser Check", code })).entityId, "browser-check-2");
});

test("llm-bawt down: 503, the row stays claimed with its hash across a reboot, the same code resumes", { skip }, async () => {
  const h = harness();
  const code = (await B.bootOwnerSetup(h.deps)).printed!;
  h.failProfiles.next = 1;
  await assert.rejects(B.claimOwner(h.deps, { ...CLAIM, code }), (e: Bootstrap.SetupError) => e.status === 503);
  const claimed = await bootRow();
  assert.equal(claimed?.state, "claimed");
  assert.deepEqual(await B.bootOwnerSetup(h.deps), { state: "claimed", printed: null });
  assert.equal((await bootRow())?.codeHash, claimed?.codeHash, "a claimed row never rotates");
  assert.equal((await B.claimOwner(h.deps, { ...CLAIM, code })).entityId, claimed?.entityId);
  assert.equal((await bootRow())?.state, "done");
  assert.equal(await count("AuthUser"), 1);
});

test("llm-bawt is told who owns the install, for a new and a bound owner, before setup finishes", { skip }, async () => {
  const h = harness();
  const code = (await B.bootOwnerSetup(h.deps)).printed!;
  assert.equal(await B.publishOwner(h.deps), null, "nobody owns it yet");
  h.failOwner.next = 1;
  await assert.rejects(B.claimOwner(h.deps, { ...CLAIM, code }), (e: Bootstrap.SetupError) => e.status === 503);
  assert.equal((await bootRow())?.state, "claimed", "retryable with the same code");
  await B.claimOwner(h.deps, { ...CLAIM, code });
  assert.deepEqual(h.owners, ["ada-owner"]);

  await db!.raw.query(`TRUNCATE "AuthBootstrap", "AuthUser" CASCADE`);
  const bound = harness();
  const deps = { ...bound.deps, ownerEntityId: "existing" };
  await B.claimOwner(deps, { ...CLAIM, code: (await B.bootOwnerSetup(deps)).printed! });
  assert.deepEqual(bound.owners, ["existing"]);
});

test("an install claimed earlier tells llm-bawt at boot, retrying while it is down", { skip }, async () => {
  const h = harness();
  await B.claimOwner(h.deps, { ...CLAIM, code: (await B.bootOwnerSetup(h.deps)).printed! });
  h.owners.length = 0;
  h.logs.length = 0;
  h.failOwner.next = 7;
  const waits: number[] = [];
  assert.equal(await B.publishOwner(h.deps, async (ms) => { waits.push(ms); }), "ada-owner");
  assert.deepEqual(h.owners, ["ada-owner"]);
  assert.deepEqual(waits, [2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
  assert.equal(h.logs.length, 1, "one line, not one per attempt");
});

test("a crash creating the AuthUser, or after it, resumes to one owner", { skip }, async () => {
  const h = harness();
  const code = (await B.bootOwnerSetup(h.deps)).printed!;
  h.failCreate.next = 1;
  await assert.rejects(B.claimOwner(h.deps, { ...CLAIM, code }), /crashed creating the owner/);
  assert.equal((await bootRow())?.state, "claimed");
  assert.equal(await count("AuthUser"), 0);
  await B.claimOwner(h.deps, { ...CLAIM, code });
  assert.equal(await count("AuthUser"), 1);

  // Crash between the AuthUser insert and claimed → done.
  await db!.raw.query(`UPDATE "AuthBootstrap" SET state = 'claimed', "codeHash" = $1 WHERE id = 'owner'`, [B.hashSetupCode(code)]);
  await B.claimOwner(h.deps, { ...CLAIM, code });
  assert.equal(await count("AuthUser"), 1);
  assert.equal((await bootRow())?.state, "done");
});

test("the database refuses to verify a placeholder email; a real one verifies", { skip }, async () => {
  const auth = await runtime.getAuth();
  const ctx = await auth.$context;
  await auth.api.createUser({ body: { email: "p@unclaimed.invalid", password: "password123", name: "P", data: { entityId: "p", emailPlaceholder: true } } });
  await auth.api.createUser({ body: { email: "r@example.test", password: "password123", name: "R", data: { entityId: "r" } } });
  const { rows } = await db!.raw.query(`SELECT id, "entityId" FROM "AuthUser"`);
  const id = (entityId: string) => rows.find((r) => r.entityId === entityId).id as string;
  await assert.rejects(ctx.internalAdapter.updateUser(id("p"), { emailVerified: true }), /Placeholder email cannot be verified/);
  await ctx.internalAdapter.updateUser(id("r"), { emailVerified: true });
  const verified = await db!.raw.query(`SELECT "entityId", "emailVerified" FROM "AuthUser" ORDER BY "entityId"`);
  assert.deepEqual(verified.rows, [{ entityId: "p", emailVerified: false }, { entityId: "r", emailVerified: true }]);
  // Clearing the placeholder and verifying in one write is allowed (2c's real-email claim).
  await ctx.internalAdapter.updateUser(id("p"), { email: "p@example.test", emailPlaceholder: false, emailVerified: true });
});

test("passkeys map to AuthPasskey: listed for their owner, deleted, and gone with the user", { skip }, async () => {
  const h = harness();
  const { printed } = await B.bootOwnerSetup(h.deps);
  const { entityId } = await B.claimOwner(h.deps, { ...CLAIM, code: printed! });
  const auth = await runtime.getAuth();
  const signedIn = await auth.handler(new Request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: CLAIM.email, password: CLAIM.password }),
  }));
  assert.equal(signedIn.status, 200);
  const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0];
  const owner = await prisma.authUser.findUniqueOrThrow({ where: { entityId } });
  await prisma.authPasskey.create({
    data: { id: "pk1", name: "Laptop", publicKey: "pk", userId: owner.id, credentialID: "cred-1", counter: 0, deviceType: "singleDevice", backedUp: false },
  });
  await assert.rejects(
    prisma.authPasskey.create({ data: { id: "pk2", publicKey: "pk", userId: owner.id, credentialID: "cred-1", counter: 0, deviceType: "singleDevice", backedUp: false } }),
    /Unique constraint|credentialID/,
  );

  const list = await auth.handler(new Request(`${ORIGIN}/api/auth/passkey/list-user-passkeys`, { headers: { cookie, origin: ORIGIN } }));
  assert.equal(list.status, 200);
  assert.deepEqual(((await list.json()) as { id: string; name: string }[]).map((p) => [p.id, p.name]), [["pk1", "Laptop"]]);

  const del = await auth.handler(new Request(`${ORIGIN}/api/auth/passkey/delete-passkey`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ id: "pk1" }),
  }));
  assert.equal(del.status, 200);
  assert.equal(await prisma.authPasskey.count(), 0);

  await prisma.authPasskey.create({
    data: { id: "pk3", publicKey: "pk", userId: owner.id, credentialID: "cred-3", counter: 0, deviceType: "singleDevice", backedUp: false },
  });
  await prisma.authUser.delete({ where: { id: owner.id } });
  assert.equal(await prisma.authPasskey.count(), 0);
});

test("setup reset: pending rotates, claimed without an owner reopens, claimed with one completes, done refuses", { skip }, async () => {
  const h = harness();
  const reset = () => B.resetOwnerSetup({ db: prisma, newCode: h.deps.newCode, log: h.deps.log });

  const absent = await reset();
  assert.equal(absent.state, "pending");
  const rotated = (await reset()).printed!;
  assert.notEqual(rotated, absent.printed);

  h.failProfiles.next = 1;
  await assert.rejects(B.claimOwner(h.deps, { ...CLAIM, code: rotated }), (e: Bootstrap.SetupError) => e.status === 503);
  const reopened = await reset();
  assert.equal(reopened.state, "pending");
  assert.deepEqual(await bootRow(), { state: "pending", codeHash: B.hashSetupCode(reopened.printed!), entityId: null });
  await assert.rejects(B.claimOwner(h.deps, { ...CLAIM, code: rotated }), (e: Bootstrap.SetupError) => e.status === 403);

  await B.claimOwner(h.deps, { ...CLAIM, code: reopened.printed! });
  await db!.raw.query(`UPDATE "AuthBootstrap" SET state = 'claimed' WHERE id = 'owner'`);
  assert.deepEqual(await reset(), { state: "done", printed: null });
  await assert.rejects(reset(), /already complete/);
});

test("installer-held code: survives reboots, never logged, replaces a rotated code, cleared on claim", { skip }, async () => {
  const h = harness();
  const PRESET = "ABCD-EFGH-JKMN-PQRS-TVWX";
  // A tenant that booted before the installer held a code has a logged one.
  const logged = (await B.bootOwnerSetup(h.deps)).printed!;
  const deps = { ...h.deps, presetCode: PRESET };
  h.logs.length = 0;
  for (let i = 0; i < 3; i++) assert.deepEqual(await B.bootOwnerSetup(deps), { state: "pending", printed: null });
  assert.equal((await bootRow())?.codeHash, B.hashSetupCode(PRESET));
  assert.ok(h.logs.every((l) => !l.includes(PRESET) && !l.includes("Setup code")), h.logs.join("\n"));
  await assert.rejects(B.claimOwner(deps, { ...CLAIM, code: logged }), (e: Bootstrap.SetupError) => e.status === 403);
  // Reset keeps the installer's code rather than minting an unlogged one.
  assert.deepEqual(await B.resetOwnerSetup({ db: prisma, presetCode: PRESET, log: h.deps.log }), { state: "pending", printed: null });
  assert.equal((await bootRow())?.codeHash, B.hashSetupCode(PRESET));
  // A new installer code (file replaced) takes over at the next boot.
  const NEXT = "ZYXW-VTSR-QPNM-KJHG-FEDC";
  await B.bootOwnerSetup({ ...h.deps, presetCode: NEXT });
  await assert.rejects(B.claimOwner(deps, { ...CLAIM, code: PRESET }), (e: Bootstrap.SetupError) => e.status === 403);
  assert.equal((await B.claimOwner(deps, { ...CLAIM, code: NEXT })).entityId, "ada-owner");
  assert.deepEqual(await bootRow(), { state: "done", codeHash: null, entityId: "ada-owner" });
  assert.deepEqual(await B.bootOwnerSetup({ ...h.deps, presetCode: NEXT }), { state: "done", printed: null });
});

test("a malformed installer code is ignored and setup falls back to a logged code", { skip }, async () => {
  const h = harness();
  const r = await B.bootOwnerSetup({ ...h.deps, presetCode: "  short " });
  assert.ok(r.printed && r.printed.startsWith("CODE-"));
  assert.equal(B.presetSetupCode(""), undefined);
  assert.equal(B.presetSetupCode(" ABCD-EFGH-JKMN-PQRS-TVWX\n"), "ABCD-EFGH-JKMN-PQRS-TVWX");
});
