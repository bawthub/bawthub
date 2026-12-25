/**
 * The one reader of the sign-in proxy's identity header (TASK-1337).
 *
 * Any caller that reaches this server can send an identity header, so one is
 * believed only when the deployment opted in and the request also carries the
 * proxy's shared secret. Without a usable secret no header is believed.
 * docs/IDENTITY_PROXY_TRUST.md has the setup.
 *
 *   BAWTHUB_IDENTITY_HEADERS=trusted | untrusted
 *     unset → untrusted in every environment; anything else → startup error.
 *   BAWTHUB_IDENTITY_PROXY_SECRET_FILE / BAWTHUB_IDENTITY_PROXY_SECRET
 *   BAWTHUB_IDENTITY_HEADER   the header naming the person (default X-Forwarded-Email)
 */

import type { Context } from "hono";
import { readServiceToken, secretsEqual } from "../auth/serviceToken";

export const PROXY_SECRET_HEADER = "x-bawthub-proxy-secret";
const DEFAULT_IDENTITY_HEADER = "x-forwarded-email";

export type IdentityHeaderTrust = "trusted" | "untrusted";

export function identityHeaderTrust(env: NodeJS.ProcessEnv = process.env): IdentityHeaderTrust {
  const raw = env.BAWTHUB_IDENTITY_HEADERS?.trim();
  if (!raw) return "untrusted";
  if (raw === "trusted" || raw === "untrusted") return raw;
  throw new Error(`BAWTHUB_IDENTITY_HEADERS must be "trusted" or "untrusted" (got ${JSON.stringify(raw)})`);
}

/** The proxy's secret, or why identity headers can't be believed. */
function proxySecret(env: NodeJS.ProcessEnv): { secret: string } | { problem: string } {
  try {
    const secret = readServiceToken({
      BAWTHUB_SERVICE_TOKEN_FILE: env.BAWTHUB_IDENTITY_PROXY_SECRET_FILE,
      BAWTHUB_SERVICE_TOKEN: env.BAWTHUB_IDENTITY_PROXY_SECRET,
    });
    return secret ? { secret } : { problem: "BAWTHUB_IDENTITY_PROXY_SECRET is not set" };
  } catch {
    return { problem: "the sign-in proxy's secret is missing, unreadable or shorter than 32 characters" };
  }
}

/** Startup check: a bad setting throws; trust without a usable secret is logged loudly. */
export function checkIdentityHeaderTrust(env: NodeJS.ProcessEnv = process.env): void {
  if (identityHeaderTrust(env) !== "trusted") return;
  const found = proxySecret(env);
  if ("problem" in found) {
    console.error(`[auth] identity headers are IGNORED, so the sign-in proxy signs nobody in: ${found.problem}`);
  }
}

/** Whether this deployment can believe its sign-in proxy at all. */
export function identityHeadersTrusted(env: NodeJS.ProcessEnv = process.env): boolean {
  return identityHeaderTrust(env) === "trusted" && "secret" in proxySecret(env);
}

/** The person the sign-in proxy proved this request is from: an email or a user id. */
export function provenProxyIdentity(c: Context, env: NodeJS.ProcessEnv = process.env): string | null {
  if (identityHeaderTrust(env) !== "trusted") return null;
  const presented = c.req.header(PROXY_SECRET_HEADER);
  const found = presented ? proxySecret(env) : null;
  if (!presented || !found || !("secret" in found) || !secretsEqual(presented, found.secret)) return null;
  return c.req.header(env.BAWTHUB_IDENTITY_HEADER?.trim() || DEFAULT_IDENTITY_HEADER)?.trim() || null;
}
