/**
 * Owner adoption and one-use enroll links (TASK-2426).
 *
 * Moving an existing install to sign-in sessions without a lock-out: before
 * the switch, the operator adopts an existing user profile as the owner from
 * the server shell, and issues one-use links that let the owner add passkeys
 * while the deployment is in the enroll transition (deployment.ts). Only
 * then is BAWTHUB_AUTH_SESSIONS set to on.
 *
 * Trust: the server shell is the root, as for the first-run setup code. An
 * enroll session is minted two ways only: by redeeming a link, or by POST
 * ENROLL_PROXY_PATH when the deployment trusts identity headers from a
 * sanitizing proxy, the verified user is the adopted owner and the Origin
 * matches. Untrusted headers never mint one. Each link is 256 random bits, stored only as a hash in
 * AuthVerification, valid for ENROLL_LINK_TTL_S, and consumed by the same
 * delete that checks it, so it works once. Links are redeemed only in enroll
 * mode. The minted session lasts ENROLL_SESSION_TTL_S and is never refreshed.
 *
 * The adopted owner has no password or passkey: until a passkey is added, an
 * enroll link or the trusted-proxy enroll is the only way into the account.
 *
 * A locked-out owner sets a new password from the same shell in any mode
 * (setOwnerPassword, `bh reset-password`).
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { AuthInstance } from "./instance";
import { hashPassword } from "better-auth/crypto";
import { MAX_PASSWORD, MIN_PASSWORD, OWNER_ROW } from "./bootstrap";
import { BROWSER_CHECK_ENTITY_ID, ENROLL_SESSION_AGENT, mintShortSession, type MintedCookie } from "./browserCheck";
import { isWellFormedUserId } from "../identity/userDirectory";

export const ENROLL_LINK_PATH = "/api/auth/enroll";
export const ENROLL_PROXY_PATH = "/api/auth/enroll/proxy";
export const ENROLL_LANDING_PATH = "/tools/settings/profile";
export const ENROLL_IDENTIFIER = "owner-enroll";
export const ENROLL_LINK_TTL_S = 30 * 60;
export const ENROLL_SESSION_TTL_S = 30 * 60;
const MAX_LINKS = 5;

export class EnrollError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "EnrollError";
  }
}

type Db = Pick<PrismaClient, "authBootstrap" | "authUser" | "authVerification" | "authPasskey">;
type LinkDb = Pick<PrismaClient, "authBootstrap" | "authUser" | "authVerification">;

export function hashEnrollToken(token: string): string {
  return createHash("sha256").update(`bawthub-owner-enroll:${token}`, "utf8").digest("hex");
}

/**
 * Bind the existing profile `entityId` to an admin account with no password,
 * and mark first-run setup done so no setup code is offered. Idempotent for
 * the same owner; refuses a different owner once setup is done.
 */
export async function adoptOwner(
  auth: AuthInstance,
  db: Pick<PrismaClient, "authBootstrap" | "authUser">,
  input: { entityId: string; name: string; profileExists: (id: string) => Promise<boolean> },
): Promise<{ entityId: string; created: boolean }> {
  const { entityId, name } = input;
  if (!isWellFormedUserId(entityId) || entityId === BROWSER_CHECK_ENTITY_ID) {
    throw new EnrollError("owner_id_invalid", `${JSON.stringify(entityId)} is not a valid user id`);
  }
  const row = await db.authBootstrap.findUnique({ where: { id: OWNER_ROW } });
  if (row?.state === "done" && row.entityId && row.entityId !== entityId) {
    throw new EnrollError("owner_taken", `Owner setup is already done for ${row.entityId}`);
  }
  if (row?.state === "claimed" && row.entityId !== entityId) {
    throw new EnrollError("setup_in_progress", "A first-run owner setup is in progress; finish or reset it first");
  }
  if (!(await input.profileExists(entityId))) {
    throw new EnrollError("owner_profile_missing", `No user profile ${JSON.stringify(entityId)} exists`);
  }

  let user = await db.authUser.findUnique({ where: { entityId }, select: { id: true, role: true } });
  let created = false;
  if (!user) {
    const ctx = await auth.$context;
    await ctx.internalAdapter.createUser({
      name: name || entityId,
      // A placeholder: never verified, never usable for password sign-in or linking.
      email: `${entityId}@owner.bawthub.invalid`,
      emailVerified: false,
      emailPlaceholder: true,
      entityId,
      role: "admin",
    }, { method: "admin" });
    user = await db.authUser.findUnique({ where: { entityId }, select: { id: true, role: true } });
    if (!user) throw new EnrollError("owner_create_failed", "The owner account was not created");
    created = true;
  } else if (user.role !== "admin") {
    await db.authUser.update({ where: { entityId }, data: { role: "admin" } });
  }

  await db.authBootstrap.createMany({ data: [{ id: OWNER_ROW, state: "done", entityId }], skipDuplicates: true });
  await db.authBootstrap.updateMany({
    where: { id: OWNER_ROW, state: { not: "done" } },
    data: { state: "done", entityId, codeHash: null },
  });
  return { entityId, created };
}

/** The adopted owner's account, or an EnrollError. */
async function ownerAccount(db: Pick<PrismaClient, "authBootstrap" | "authUser">): Promise<{ id: string; entityId: string }> {
  const row = await db.authBootstrap.findUnique({ where: { id: OWNER_ROW } });
  if (row?.state !== "done" || !row.entityId) throw new EnrollError("no_owner", "No owner has been adopted");
  const user = await db.authUser.findUnique({ where: { entityId: row.entityId }, select: { id: true, role: true, banned: true } });
  if (!user || user.role !== "admin" || user.banned) throw new EnrollError("no_owner", "The owner account is missing or disabled");
  return { id: user.id, entityId: row.entityId };
}

/**
 * Give the owner a new password and end their sessions, so whoever had the old
 * one is out too. Passkeys, linked providers, connection tokens and all other
 * data stay. Needs only the database: neither the signing secret nor llm-bawt
 * has to be reachable. Returns the email to sign in with, which is often
 * forgotten along with the password.
 */
export async function setOwnerPassword(
  db: Pick<PrismaClient, "authBootstrap" | "authUser" | "authAccount" | "authSession" | "$transaction">,
  password: string,
): Promise<{ entityId: string; email: string }> {
  if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
    throw new EnrollError("invalid_password", `The password must be ${MIN_PASSWORD}–${MAX_PASSWORD} characters. Nothing was changed.`);
  }
  const owner = await ownerAccount(db);
  const hash = await hashPassword(password);
  const { email } = await db.authUser.findUniqueOrThrow({ where: { id: owner.id }, select: { email: true } });
  await db.$transaction(async (tx) => {
    // One reset at a time: nothing in the schema stops two from each adding a password account.
    await tx.$queryRaw`SELECT 1 FROM "AuthUser" WHERE id = ${owner.id} FOR UPDATE`;
    const { count } = await tx.authAccount.updateMany({ where: { userId: owner.id, providerId: "credential" }, data: { password: hash } });
    if (count === 0) {
      // An adopted owner has no password account yet. Better Auth's own shape: accountId is the user id.
      await tx.authAccount.create({ data: { id: randomUUID(), userId: owner.id, accountId: owner.id, providerId: "credential", password: hash } });
    }
    await tx.authSession.deleteMany({ where: { userId: owner.id } });
  });
  return { entityId: owner.entityId, email };
}

/** One-use links for the owner, each valid ENROLL_LINK_TTL_S. */
export async function issueEnrollLinks(db: LinkDb, baseURL: string, count: number, now: () => Date = () => new Date()): Promise<{ urls: string[]; expiresAt: Date }> {
  if (!Number.isInteger(count) || count < 1 || count > MAX_LINKS) throw new EnrollError("bad_count", `Issue 1–${MAX_LINKS} links`);
  await ownerAccount(db);
  const expiresAt = new Date(now().valueOf() + ENROLL_LINK_TTL_S * 1000);
  const urls: string[] = [];
  for (let i = 0; i < count; i++) {
    const token = randomBytes(32).toString("base64url");
    await db.authVerification.create({ data: { id: randomUUID(), identifier: ENROLL_IDENTIFIER, value: hashEnrollToken(token), expiresAt } });
    urls.push(`${new URL(baseURL).origin}${ENROLL_LINK_PATH}?t=${token}`);
  }
  return { urls, expiresAt };
}

/** Remove every unused enroll link (before the switch to on). */
export async function revokeEnrollLinks(db: Pick<PrismaClient, "authVerification">): Promise<number> {
  const { count } = await db.authVerification.deleteMany({ where: { identifier: ENROLL_IDENTIFIER } });
  return count;
}

/**
 * Spend a link: the delete that finds it is the single-use check. Returns a
 * short owner session's cookies.
 */
export async function redeemEnrollLink(
  auth: AuthInstance,
  db: LinkDb,
  token: string,
  now: () => Date = () => new Date(),
): Promise<{ entityId: string; sessionId: string; cookies: MintedCookie[] }> {
  if (!token || token.length > 128) throw new EnrollError("invalid_link", "This enroll link is not valid");
  const { count } = await db.authVerification.deleteMany({
    where: { identifier: ENROLL_IDENTIFIER, value: hashEnrollToken(token), expiresAt: { gt: now() } },
  });
  if (count !== 1) throw new EnrollError("invalid_link", "This enroll link is not valid, expired, or was already used");
  const owner = await ownerAccount(db);
  const expiresAt = new Date(now().valueOf() + ENROLL_SESSION_TTL_S * 1000);
  const minted = await mintShortSession(auth, owner.id, expiresAt, ENROLL_SESSION_AGENT);
  return { entityId: owner.entityId, ...minted };
}

/**
 * Passkeys without a link (TASK-2426, TASK-2544): behind a trusted identity
 * proxy that already verified the owner, mint the same short enroll session
 * for that owner, for the first passkey or another one. The proxy identity
 * already grants full access while headers are trusted, so this adds no
 * authority. `proxyEntityId` must come from resolveProxyIdentity, which is
 * null unless identity headers are trusted, so the dev picker never
 * qualifies; once header trust is retired, more passkeys are added from a
 * passkey sign-in.
 */
export async function mintProxyOwnerSession(
  auth: AuthInstance,
  db: Pick<PrismaClient, "authBootstrap" | "authUser">,
  proxyEntityId: string | null,
  now: () => Date = () => new Date(),
): Promise<{ entityId: string; sessionId: string; cookies: MintedCookie[] }> {
  if (!proxyEntityId) throw new EnrollError("not_verified", "Sign in through the site's login first");
  const owner = await ownerAccount(db);
  if (owner.entityId !== proxyEntityId) throw new EnrollError("not_owner", "Only the owner can add a passkey here");
  const expiresAt = new Date(now().valueOf() + ENROLL_SESSION_TTL_S * 1000);
  const minted = await mintShortSession(auth, owner.id, expiresAt, ENROLL_SESSION_AGENT);
  return { entityId: owner.entityId, ...minted };
}

export interface PasskeyInventoryRow {
  id: string;
  name: string | null;
  deviceType: string;
  backedUp: boolean;
  aaguid: string | null;
  createdAt: Date | null;
}

/** The owner's registered passkeys, oldest first: the pre-switch inventory. */
export async function ownerPasskeys(db: Db): Promise<{ entityId: string; passkeys: PasskeyInventoryRow[] }> {
  const owner = await ownerAccount(db);
  const passkeys = await db.authPasskey.findMany({
    where: { userId: owner.id },
    select: { id: true, name: true, deviceType: true, backedUp: true, aaguid: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  return { entityId: owner.entityId, passkeys };
}

/** Remove one of the owner's passkeys by id (inventory cleanup). */
export async function removeOwnerPasskey(db: Db, id: string): Promise<boolean> {
  const owner = await ownerAccount(db);
  const { count } = await db.authPasskey.deleteMany({ where: { id, userId: owner.id } });
  return count === 1;
}
