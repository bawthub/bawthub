/**
 * TASK-2426: the apps a user has let connect through BawtHub's OAuth server
 * (MCP clients such as Claude Code). Better Auth's delete-consent removes only
 * the consent row, so revoking here also deletes that client's access and
 * refresh tokens for the user, in one transaction: a revoked app loses access
 * at once and must ask again.
 */

import type { PrismaClient } from "@prisma/client";

export interface ConnectedApp {
  clientId: string;
  name: string | null;
  scopes: string[];
  connectedAt: string | null;
}

type Db = Pick<PrismaClient, "authOAuthConsent" | "authOAuthAccessToken" | "authOAuthRefreshToken" | "$transaction">;

export async function listConnectedApps(db: Db, userId: string): Promise<ConnectedApp[]> {
  const consents = await db.authOAuthConsent.findMany({
    where: { userId },
    include: { client: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  return consents.map((c) => ({
    clientId: c.clientId,
    name: c.client?.name ?? null,
    scopes: c.scopes,
    connectedAt: c.createdAt ? c.createdAt.toISOString() : null,
  }));
}

/** True when the user had granted this client anything to revoke. */
export async function revokeConnectedApp(db: Db, userId: string, clientId: string): Promise<boolean> {
  const where = { userId, clientId };
  const [consents, access, refresh] = await db.$transaction([
    db.authOAuthConsent.deleteMany({ where }),
    db.authOAuthAccessToken.deleteMany({ where }),
    db.authOAuthRefreshToken.deleteMany({ where }),
  ]);
  return consents.count + access.count + refresh.count > 0;
}
