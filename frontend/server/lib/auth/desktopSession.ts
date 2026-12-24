/** TASK-3949: who a browser is signed in as, for signing the desktop app in too. */
import type { Context } from "hono";
import { browserCheckExpired, mintDesktopSession, PHONE_SESSION_AGENT, type MintedCookie } from "./browserCheck";
import { withClientIp } from "./clientIp";
import type { AuthRuntime } from "./runtime";

export interface HandoffPerson {
  /** Shown on the confirm page. */
  label: string;
  /** Creates the app's own session; call it once the app proves it asked. */
  mint: (app?: "phone") => Promise<MintedCookie[]>;
}

/**
 * The person this browser's own cookie signs in; null when nobody is, and
 * throws for a session that can't be handed on or a sign-in outage. Reads
 * only the cookie, never a bearer or an identity header.
 */
export async function desktopHandoffPerson(c: Context, runtime: AuthRuntime): Promise<HandoffPerson | null> {
  const cookie = c.req.header("cookie");
  if (!cookie) return null;
  const [auth, ip] = await Promise.all([runtime.getAuth(), runtime.clientIp(c)]);
  const login = await auth.api.getSession({
    headers: withClientIp(new Headers({ cookie }), ip),
    query: { disableCookieCache: true, disableRefresh: true },
  });
  if (!login) return null;
  const user = login.user as { id: string; name?: string | null; entityId?: string | null };
  const session = login.session as { expiresAt: Date; createdAt: Date; userAgent?: string | null; impersonatedBy?: string | null };
  // Signed in, but not as someone to hand on: "nobody" would ask them to sign in again forever.
  if (!user.entityId || session.impersonatedBy || browserCheckExpired(user.entityId, session.createdAt)) {
    throw new Error("this session can't be handed on");
  }
  return { label: user.name || user.entityId, mint: (app) => mintDesktopSession(auth, user.id, session, app && PHONE_SESSION_AGENT) };
}
