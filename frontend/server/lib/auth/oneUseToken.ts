/**
 * One-use sign-in link tokens: the owner's enroll links (ownerEnroll.ts) and
 * bots' browser-check links (browserCheck.ts).
 *
 * A token is 256 random bits, stored only as a hash in AuthVerification, and
 * spent by the delete that finds it, so it works once. The hash includes the
 * purpose, so a token of one kind is never accepted as the other. An optional
 * subject (who the link was made for) is kept in the row's identifier and
 * handed back when the token is spent.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

type TokenDb = Pick<PrismaClient, "authVerification">;

const MAX_TOKEN = 128;

function hashToken(purpose: string, token: string): string {
  return createHash("sha256").update(`bawthub-${purpose}:${token}`, "utf8").digest("hex");
}

export async function issueOneUseToken(db: TokenDb, purpose: string, expiresAt: Date, subject?: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const identifier = subject === undefined ? purpose : `${purpose}:${subject}`;
  await db.authVerification.create({ data: { id: randomUUID(), identifier, value: hashToken(purpose, token), expiresAt } });
  return token;
}

/** Spend a token. Null when it is unknown, expired or already used. */
export async function spendOneUseToken(db: TokenDb, purpose: string, token: string, now: Date): Promise<{ subject: string } | null> {
  if (!token || token.length > MAX_TOKEN) return null;
  const row = await db.authVerification.findFirst({
    where: {
      OR: [{ identifier: purpose }, { identifier: { startsWith: `${purpose}:` } }],
      value: hashToken(purpose, token),
      expiresAt: { gt: now },
    },
    select: { id: true, identifier: true },
  });
  if (!row) return null;
  // Of several requests that found the row, only the one that deletes it wins.
  const { count } = await db.authVerification.deleteMany({ where: { id: row.id } });
  return count === 1 ? { subject: row.identifier.slice(purpose.length + 1) } : null;
}
