/**
 * auth:token (TASK-2897): personal connection tokens for outside MCP clients,
 * from the server shell (inside the frontend container, where DATABASE_URL is
 * set). Lets an admin or a bot connect the owner's app with no browser step:
 *
 *   pnpm auth:token mint <entityId> <name...>   prints the token once, on stdout only
 *   pnpm auth:token list <entityId>             active tokens (id, name, created, last used)
 *   pnpm auth:token revoke <entityId> <id>      revoke one
 *
 * Use the token as `Authorization: Bearer <token>` on the MCP server. See
 * lib/auth/personalTokens.ts.
 */

import { prisma } from "../lib/prisma";
import { cleanTokenName, listPersonalTokens, mintPersonalToken, revokePersonalToken } from "../lib/auth/personalTokens";

const USAGE = "usage: auth:token mint <entityId> <name...> | list <entityId> | revoke <entityId> <id>";

async function userIdFor(entityId: string | undefined): Promise<string | null> {
  if (!entityId) return null;
  const user = await prisma.authUser.findUnique({ where: { entityId }, select: { id: true } });
  if (!user) console.error(`auth:token: no sign-in account for ${entityId}`);
  return user?.id ?? null;
}

async function main(args: string[]): Promise<number> {
  const [command, entityId, ...rest] = args;
  if (!["mint", "list", "revoke"].includes(command ?? "") || !entityId) {
    console.error(USAGE);
    return 2;
  }
  const userId = await userIdFor(entityId);
  if (!userId) return 1;
  if (command === "mint") {
    const name = cleanTokenName(rest.join(" "));
    if (!name) {
      console.error("auth:token: give the token a name of up to 80 characters");
      return 2;
    }
    const { id, token } = await mintPersonalToken(prisma, userId, name);
    console.error(`Minted token ${id} (${name}) for ${entityId}.`);
    console.log(token);
    return 0;
  }
  if (command === "list") {
    for (const t of await listPersonalTokens(prisma, userId)) {
      console.log([t.id, t.name, t.createdAt, t.lastUsedAt ?? "never used"].join("\t"));
    }
    return 0;
  }
  if (!rest[0]) {
    console.error(USAGE);
    return 2;
  }
  const revoked = await revokePersonalToken(prisma, userId, rest[0]);
  console.log(revoked ? `Revoked ${rest[0]}; MCP access ends within a minute.` : `No active token ${rest[0]} for ${entityId}.`);
  return revoked ? 0 : 1;
}

// The server package is CommonJS, so no top-level await here.
void (async () => {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (err) {
    console.error(`auth:token failed: ${(err as Error).message}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
})();
