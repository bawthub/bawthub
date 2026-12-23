import type { Context, Next } from "hono";
import { requestUser, userRequired } from "../lib/identity/requestUser";
import { serviceCaller } from "../lib/identity/serviceCaller";

/**
 * A bot or job reaching `/api/preferences*` must act for a named user
 * (TASK-3840). Without one these routes use the shared `_anonymous` record,
 * so a bot's change would answer 200 and never reach the person it was for.
 */
export async function preferenceUserGuard(c: Context, next: Next) {
  if (serviceCaller(c) && !requestUser(c)) return userRequired(c);
  await next();
}
