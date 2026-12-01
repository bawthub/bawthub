import type { Context } from "hono";
import { isShortSessionAgent } from "./browserCheck";
import { withClientIp } from "./clientIp";
import type { createInspectionSessions } from "./inspectionSessions";
import type { AuthRuntime } from "./runtime";

type OwnerLogin = { accountId: string; entityId: string } | "sign_in_required" | "owner_sign_in_required";

/** Check the human's live cookie, never a service caller or selected subject. */
export async function inspectionOwnerLogin(
  c: Context, runtime: AuthRuntime, sessions: Pick<ReturnType<typeof createInspectionSessions>, "ownerFor">,
): Promise<OwnerLogin> {
  const cookie = c.req.header("Cookie");
  if (!cookie) return "sign_in_required";
  const [auth, ip] = await Promise.all([runtime.getAuth(), runtime.clientIp(c)]);
  const login = await auth.api.getSession({
    headers: withClientIp(new Headers({ cookie }), ip),
    query: { disableCookieCache: true, disableRefresh: true },
  });
  if (!login) return "sign_in_required";
  const { session, user } = login;
  if (("impersonatedBy" in session && session.impersonatedBy) || isShortSessionAgent(session.userAgent)) {
    return "owner_sign_in_required";
  }
  const owner = await sessions.ownerFor(user.id);
  return owner ? { accountId: user.id, entityId: owner.entityId } : "owner_sign_in_required";
}
