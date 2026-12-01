/**
 * Whether forwarded identity headers (`X-Forwarded-Email` & co.) are trusted
 * (TASK-1337).
 *
 * Only a deployment behind an identity proxy that strips and re-sets those
 * headers (prod: Traefik → Authelia) may trust them. On the LAN dev host any
 * caller can send `X-Forwarded-Email: <someone>@…` and become them, so there they
 * are ignored and the user comes from the validated picker selection instead.
 *
 *   BAWTHUB_IDENTITY_HEADERS=trusted | untrusted
 *   unset → untrusted in every environment; anything else → startup error.
 */

export type IdentityHeaderTrust = "trusted" | "untrusted";

export function identityHeaderTrust(env: NodeJS.ProcessEnv = process.env): IdentityHeaderTrust {
  const raw = env.BAWTHUB_IDENTITY_HEADERS?.trim();
  if (!raw) return "untrusted";
  if (raw === "trusted" || raw === "untrusted") return raw;
  throw new Error(`BAWTHUB_IDENTITY_HEADERS must be "trusted" or "untrusted" (got ${JSON.stringify(raw)})`);
}

export function identityHeadersTrusted(env: NodeJS.ProcessEnv = process.env): boolean {
  return identityHeaderTrust(env) === "trusted";
}
