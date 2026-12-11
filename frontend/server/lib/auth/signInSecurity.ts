/**
 * What sign-in protection this install actually enforces (TASK-2544), for the
 * read-only Settings → Sign-in security section. Every value comes from the
 * running server: the deployment env parsed at boot, header trust, and the
 * stored sign-in settings. Never a frontend copy.
 */

import { passkeyDefaultName } from "./passkeyName";
import type { PrismaClient } from "@prisma/client";
import type { AuthDeployment } from "./deployment";
import type { AuthSettingsSnapshot } from "./settings";

export type SessionMode = "off" | "enroll" | "on";

export interface SignInSecurityReport {
  sessionMode: SessionMode;
  /** Sign-in URL from BAWTHUB_AUTH_URL; null with sessions off. */
  signInOrigin: string | null;
  /** Whether forwarded identity headers from a sanitizing proxy are trusted. */
  proxyHeadersTrusted: boolean;
  passkey: { domain: string; origins: string[] } | null;
  /** Password sign-in setting; recovery by password stays available regardless. */
  passwordEnabled: boolean;
  oidcProviders: { providerId: string; name: string }[];
  /** The signed-in account's passkeys; null when not signed in. */
  passkeys: PasskeySite[] | null;
}

export interface PasskeySite {
  id: string;
  name: string | null;
  /** Relying party id it is bound to; null when it predates recording. */
  domain: string | null;
  /** Site it was added on; null when it predates recording. */
  origin: string | null;
  createdAt: string | null;
}

export function sessionMode(d: AuthDeployment): SessionMode {
  if (!d.sessions) return "off";
  return d.enroll ? "enroll" : "on";
}

export function passkeyScopeOf(d: AuthDeployment): { domain: string; origins: string[] } | null {
  if (!d.sessions) return null;
  if (d.passkey) return { domain: d.passkey.rpID, origins: [...d.passkey.origins] };
  return { domain: new URL(d.baseURL).hostname, origins: [d.baseURL] };
}

export async function signInSecurityReport(input: {
  deployment: AuthDeployment;
  proxyHeadersTrusted: boolean;
  settings: AuthSettingsSnapshot;
  db: Pick<PrismaClient, "authPasskey">;
  /** AuthUser.id of the signed-in account, or null. */
  userId: string | null;
}): Promise<SignInSecurityReport> {
  const { deployment, settings } = input;
  const passkeys = input.userId
    ? (await input.db.authPasskey.findMany({
        where: { userId: input.userId },
        select: { id: true, name: true, rpId: true, origin: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      })).map((k) => ({ id: k.id, name: k.name, domain: k.rpId, origin: k.origin, createdAt: k.createdAt?.toISOString() ?? null }))
    : null;
  return {
    sessionMode: sessionMode(deployment),
    signInOrigin: deployment.sessions ? deployment.baseURL : null,
    proxyHeadersTrusted: input.proxyHeadersTrusted,
    passkey: passkeyScopeOf(deployment),
    passwordEnabled: settings.passwordEnabled,
    oidcProviders: (settings.oidcProviders ?? []).map((p) => ({ providerId: p.providerId, name: p.displayName })),
    passkeys,
  };
}

/** Better Auth's successful, session-bound options already contain only this user's credentials. */
export async function filterSharedRpExclusions(
  response: Response,
  rpId: string,
  db: () => Pick<PrismaClient, "authPasskey">,
): Promise<Response> {
  const options = await response.clone().json() as { excludeCredentials?: { id: string }[] };
  if (!options.excludeCredentials?.length) return response;
  // A credential minted under a previous host RP is unusable for the new RP,
  // but some password managers refuse creation just because its ID is listed.
  const matching = await db().authPasskey.findMany({
    where: { rpId, credentialID: { in: options.excludeCredentials.map((key) => key.id) } },
    select: { credentialID: true },
  });
  const ids = new Set(matching.map((row) => row.credentialID));
  options.excludeCredentials = options.excludeCredentials.filter((key) => ids.has(key.id));
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return Response.json(options, { status: response.status, headers });
}

/**
 * After a successful registration, note where the passkey was made, and name
 * it when it came without one (Settings has no name box). `body` is the
 * registration response; Better Auth returns the new passkey row.
 */
export async function recordPasskeySite(
  db: Pick<PrismaClient, "authPasskey">,
  userId: string,
  body: unknown,
  site: { domain: string; origin: string },
  userAgent?: string | null,
): Promise<void> {
  const row = body as { id?: unknown; name?: unknown; aaguid?: unknown } | null;
  const id = row?.id;
  if (typeof id !== "string" || !id) return;
  await db.authPasskey.updateMany({ where: { id, userId, rpId: null }, data: { rpId: site.domain, origin: site.origin } });
  if (typeof row?.name === "string" && row.name.trim()) return;
  const name = passkeyDefaultName(typeof row?.aaguid === "string" ? row.aaguid : null, userAgent, site.origin);
  await db.authPasskey.updateMany({ where: { id, userId, name: null }, data: { name } });
}
