/** Whether a user's sign-in account is an admin's, for callers that have only the user's id. */
import type { PrismaClient } from "@prisma/client";

export async function isAdminAccount(db: Pick<PrismaClient, "authUser">, entityId: string): Promise<boolean> {
  const account = await db.authUser.findUnique({ where: { entityId }, select: { role: true, banned: true } });
  return account?.role === "admin" && !account.banned;
}
