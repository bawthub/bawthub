/**
 * The service bearer on llm-bawt's operator writes (TASK-2370). Those routes
 * refuse a request without the service token; the API key admits the caller but
 * does not grant this authority. The proxies add it for the routes marked
 * `bearer` in routeRules.ts, after the route guard has decided this person may
 * use them.
 */

import type { Context } from "hono";
import { requestUser } from "../identity/requestUser";
import { serviceCaller } from "../identity/serviceCaller";
import { readServiceToken, ServiceTokenError } from "./serviceToken";

function refusal(c: Context, status: 403 | 503, code: string, error: string): Response {
  c.header("Cache-Control", "no-store");
  return c.json({ error, code, detail: error }, status);
}

/** The `Authorization` value for this person's operator call, or the Response to send instead. */
export function operatorAuthorization(c: Context, readToken: () => string | null = readServiceToken): string | Response {
  // The guard refused these already; the token never goes out without a person.
  if (serviceCaller(c) || !requestUser(c)) return refusal(c, 403, "operator_required", "A person must make this change in BawtHub");
  let token: string | null;
  try {
    token = readToken();
  } catch (err) {
    if (err instanceof ServiceTokenError) {
      return refusal(c, 503, "service_token_invalid", "BawtHub's service token is unusable; this change can't be made");
    }
    throw err;
  }
  if (!token) return refusal(c, 503, "service_token_unconfigured", "BawtHub has no service token; this change can't be made");
  return `Bearer ${token}`;
}

const DECIDE_PROPOSAL = /^\/v1\/ops\/catalog-proposals\/[^/]+\/decide$/;

/**
 * TASK-2630: a catalog-proposal decision is recorded as the person this
 * request was authorized for, never a client-chosen `actor`. Returns the body
 * to forward, or null when the route is not a decision.
 */
export function boundDecisionBody(c: Context, method: string, target: string, body: string | undefined): string | null {
  if (method.toUpperCase() !== "POST" || !DECIDE_PROPOSAL.test(target)) return null;
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(body ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch { /* llm-bawt refuses the missing approve field */ }
  return JSON.stringify({ ...parsed, actor: requestUser(c) });
}

