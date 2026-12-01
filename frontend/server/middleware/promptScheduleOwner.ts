import type { Context } from "hono";
import { proxyIdentityFailed, requestUser } from "../lib/identity/requestUser";

const OWNER_ALIASES = ["user_id", "userId", "owner_user_id", "ownerUserId"];

/** Bind only schedule requests; generic history/proxy behavior is unchanged.
 * Runs after bindUpstreamUser (TASK-1337), so any client-supplied user already
 * equals the request user; this strips owner aliases and dedupes `user`. An
 * identity header that didn't resolve fails closed even if a picker selection
 * is present — a failed proxy identity never falls back to a chosen user.
 */
export function bindPromptScheduleOwner(c: Context, target: URL, options: RequestInit): Response | null {
  let path = target.pathname;
  try { path = decodeURIComponent(path); } catch { /* Preserve unrelated malformed paths. */ }
  if (path !== "/v1/prompt-schedules" && !path.startsWith("/v1/prompt-schedules/")) return null;
  if (proxyIdentityFailed(c)) {
    return c.json({ error: "Unable to resolve authenticated schedule owner" }, 401);
  }
  const owner = requestUser(c);
  if (!owner) return null;

  target.searchParams.set("user", owner); // set removes duplicate values
  for (const alias of OWNER_ALIASES) target.searchParams.delete(alias);
  if (typeof options.body === "string" && options.body.trim()) {
    let body: unknown;
    try { body = JSON.parse(options.body); } catch {
      return c.json({ error: "Schedule request body must be a JSON object" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "Schedule request body must be a JSON object" }, 400);
    }
    const record = body as Record<string, unknown>;
    // Actions use strict empty schemas; do not inject a new body field. If a
    // caller supplied user, it must agree with the authoritative query scope.
    if ("user" in record) record.user = owner;
    for (const alias of OWNER_ALIASES) delete record[alias];
    options.body = JSON.stringify(record);
  }
  return null;
}
