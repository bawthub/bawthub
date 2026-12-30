/**
 * TASK-2426: validate an MCP client's OAuth access token for llm-bawt's MCP
 * server. Runs Better Auth's own validation in process (expiry, revocation,
 * session, disabled client), so the MCP server needs no confidential client
 * secret, only the service token it already holds for the internal port.
 *
 * Active only when the token's audience includes one of this deployment's MCP
 * resources and it carries the `mcp` scope; the answer names the BawtHub user
 * entity (e.g. "operator") the MCP server then checks against its allowed set.
 */

import type { PrismaClient } from "@prisma/client";
import { getOAuthProviderApi } from "@better-auth/oauth-provider";
import { oauthProviderOptions, type AuthInstance } from "./instance";
import { isPersonalToken, resolvePersonalToken } from "./personalTokens";

export type McpIntrospection =
  | { active: false }
  | { active: true; entityId: string; clientId: string; scope: string; resource: string; exp: number };

type Users = Pick<PrismaClient, "authUser"> & Partial<Pick<PrismaClient, "authPersonalToken">>;

/** Personal tokens are re-checked at most this often by the MCP server's cache. */
const PERSONAL_TOKEN_TTL_S = 60;

function audiences(aud: unknown): string[] {
  if (typeof aud === "string") return [aud];
  return Array.isArray(aud) ? aud.filter((a): a is string => typeof a === "string") : [];
}

const strip = (url: string) => url.replace(/\/$/, "");

export async function introspectMcpToken(
  auth: AuthInstance,
  users: Users,
  resources: string[],
  token: string,
): Promise<McpIntrospection> {
  if (!resources.length || !token) return { active: false };
  if (isPersonalToken(token)) {
    // TASK-2897: a personal connection token is good for every MCP resource of
    // this deployment; a short exp keeps revocation within a minute.
    const found = users.authPersonalToken ? await resolvePersonalToken({ authPersonalToken: users.authPersonalToken }, token) : null;
    if (!found) return { active: false };
    const user = await users.authUser.findUnique({ where: { id: found.userId }, select: { entityId: true, banned: true } });
    if (!user || user.banned) return { active: false };
    return {
      active: true,
      entityId: user.entityId,
      clientId: `personal-token:${found.id}`,
      scope: "mcp",
      resource: strip(resources[0]),
      exp: Math.floor(Date.now() / 1000) + PERSONAL_TOKEN_TTL_S,
    };
  }
  const ctx = { context: await auth.$context } as unknown as Parameters<typeof getOAuthProviderApi>[0];
  const api = getOAuthProviderApi(ctx, oauthProviderOptions(resources) as unknown as Parameters<typeof getOAuthProviderApi>[1]);
  let payload: Record<string, unknown>;
  try {
    payload = (await api.validateAccessToken(token)) as Record<string, unknown>;
  } catch {
    return { active: false }; // unknown, malformed or otherwise invalid token
  }
  if (payload.active !== true || typeof payload.sub !== "string") return { active: false };
  const scope = typeof payload.scope === "string" ? payload.scope : "";
  if (!scope.split(" ").includes("mcp")) return { active: false };
  const allowed = new Set(resources.map(strip));
  const resource = audiences(payload.aud).map(strip).find((a) => allowed.has(a));
  if (!resource) return { active: false };
  const user = await users.authUser.findUnique({ where: { id: payload.sub }, select: { entityId: true, banned: true } });
  if (!user || user.banned) return { active: false };
  return {
    active: true,
    entityId: user.entityId,
    clientId: String(payload.client_id ?? ""),
    scope,
    resource,
    exp: Number(payload.exp ?? 0),
  };
}
