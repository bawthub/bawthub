/**
 * TASK-2897: revocable personal connection tokens. A long-lived MCP bearer for
 * one user, so an outside app (Claude Code on the owner's laptop) connects
 * with one non-interactive command instead of a browser sign-in. The MCP
 * server's existing introspection call admits it (mcpIntrospect.ts); no second
 * auth path. Only the SHA-256 of the token is stored; the plaintext is shown
 * once, at mint time.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export const PERSONAL_TOKEN_PREFIX = "bhpat_";
const MAX_NAME = 80;

type Db = Pick<PrismaClient, "authPersonalToken">;

export interface PersonalTokenSummary {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export const hashPersonalToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const isPersonalToken = (token: string) => token.startsWith(PERSONAL_TOKEN_PREFIX);

/**
 * The personal token in an Authorization header, or null. It parses the header
 * itself so session lookup never touches the service-token reader (identity seam).
 */
export function presentedPersonalToken(header: string | undefined | null): string | null {
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header ?? "");
  return match && isPersonalToken(match[1]) ? match[1] : null;
}

export function cleanTokenName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  return name && name.length <= MAX_NAME ? name : null;
}

export async function mintPersonalToken(db: Db, userId: string, name: string): Promise<{ id: string; token: string }> {
  const token = PERSONAL_TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const id = randomUUID();
  await db.authPersonalToken.create({ data: { id, userId, name, tokenHash: hashPersonalToken(token) } });
  return { id, token };
}

export async function listPersonalTokens(db: Db, userId: string): Promise<PersonalTokenSummary[]> {
  const rows = await db.authPersonalToken.findMany({
    where: { userId, revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, createdAt: true, lastUsedAt: true },
  });
  return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt.toISOString(), lastUsedAt: r.lastUsedAt?.toISOString() ?? null }));
}

export async function revokePersonalToken(db: Db, userId: string, id: string): Promise<boolean> {
  const result = await db.authPersonalToken.updateMany({ where: { id, userId, revokedAt: null }, data: { revokedAt: new Date() } });
  return result.count > 0;
}

/** Active, unrevoked token → its owner's user id; records last use (at most once a minute). */
export async function resolvePersonalToken(db: Db, token: string): Promise<{ id: string; userId: string } | null> {
  if (!isPersonalToken(token)) return null;
  const row = await db.authPersonalToken.findUnique({
    where: { tokenHash: hashPersonalToken(token) },
    select: { id: true, userId: true, revokedAt: true, lastUsedAt: true },
  });
  if (!row || row.revokedAt) return null;
  const now = Date.now();
  if (!row.lastUsedAt || now - row.lastUsedAt.getTime() > 60_000) {
    await db.authPersonalToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date(now) } }).catch(() => undefined);
  }
  return { id: row.id, userId: row.userId };
}
