import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { OWNER_ROW } from "./bootstrap";
import { BROWSER_CHECK_ENTITY_ID } from "./browserCheck";
import { sessionsEnforced, type AuthDeployment } from "./deployment";

export const INSPECTION_SESSION_TTL_MINUTES = 30;
const TTL_MS = INSPECTION_SESSION_TTL_MINUTES * 60_000;

type Db = Pick<PrismaClient, "authBootstrap" | "authUser" | "botInspectionSession">;
export type InspectionCaller = { accountId: string; userId: string; botId: string; origin: string };
export type InspectionSession = InspectionCaller & { id: string; expiresAt: Date };
export type InspectionLookup =
  | { status: "not_configured" | "authorization_required" | "wrong_origin" | "expired" | "revoked" }
  | { status: "connected"; session: InspectionSession };

/** The consent row lives in this installation's DB; no browser auth is minted. */
export function createInspectionSessions(db: Db, deployment: AuthDeployment, now: () => Date = () => new Date()) {
  const canonicalOrigin = deployment.sessions && sessionsEnforced(deployment) ? deployment.baseURL : null;

  async function installationOwner() {
    const setup = await db.authBootstrap.findUnique({
      where: { id: OWNER_ROW }, select: { state: true, entityId: true },
    });
    if (setup?.state !== "done" || !setup.entityId || setup.entityId === BROWSER_CHECK_ENTITY_ID) return null;
    const owner = await db.authUser.findUnique({
      where: { entityId: setup.entityId }, select: { id: true, entityId: true, role: true, banned: true },
    });
    return owner?.role === "admin" && !owner.banned ? owner : null;
  }

  /** The cookie is checked independently; a role alone is not consent authority. */
  async function ownerFor(sessionOwnerId: string) {
    if (!canonicalOrigin || !sessionOwnerId) return null;
    const owner = await installationOwner();
    return owner?.id === sessionOwnerId ? { entityId: owner.entityId } : null;
  }

  /** Only pass the auth-user ID from the human's real session, and a validated installed bot ID. */
  async function authorize(sessionOwnerId: string, botId: string) {
    if (!canonicalOrigin || !botId || !await ownerFor(sessionOwnerId)) return null;
    const where = { ownerId: sessionOwnerId, botId };
    const expiresAt = new Date(now().valueOf() + TTL_MS);
    const generation = { id: randomUUID(), origin: canonicalOrigin, expiresAt, revokedAt: null };
    return db.botInspectionSession.upsert({
      where: { ownerId_botId: where }, create: { ...where, ...generation }, update: generation,
      select: { expiresAt: true },
    });
  }

  /** Management operation; its caller must verify the actual sign-in and request origin. */
  async function revoke(sessionOwnerId: string, botId: string) {
    if (!canonicalOrigin || !sessionOwnerId || !botId) return false;
    const owner = await installationOwner();
    if (!owner || owner.id !== sessionOwnerId) return false;
    await db.botInspectionSession.updateMany({
      where: { ownerId: owner.id, botId, revokedAt: null }, data: { revokedAt: now() },
    });
    return true;
  }

  /** Never accept a user or bot ID from tool arguments: the caller is a verified turn. */
  async function lookup(caller: InspectionCaller): Promise<InspectionLookup> {
    if (!canonicalOrigin) return { status: "not_configured" };
    if (caller.origin !== canonicalOrigin) return { status: "wrong_origin" };
    const owner = await installationOwner();
    if (!owner || owner.id !== caller.accountId || owner.entityId !== caller.userId || !caller.botId) {
      return { status: "authorization_required" };
    }
    const row = await db.botInspectionSession.findUnique({
      where: { ownerId_botId: { ownerId: owner.id, botId: caller.botId } },
      select: { id: true, origin: true, expiresAt: true, revokedAt: true },
    });
    if (!row) return { status: "authorization_required" };
    if (row.origin !== canonicalOrigin) return { status: "wrong_origin" };
    if (row.revokedAt) return { status: "revoked" };
    if (row.expiresAt <= now()) return { status: "expired" };
    return { status: "connected", session: { ...caller, id: row.id, expiresAt: row.expiresAt } };
  }

  /** Recheck after loading/rendering, including a revoke-then-regrant in flight. */
  async function stillConnected(session: InspectionSession): Promise<boolean> {
    const current = await lookup(session);
    return current.status === "connected" && current.session.id === session.id;
  }

  return { ownerFor, authorize, revoke, lookup, stillConnected };
}
