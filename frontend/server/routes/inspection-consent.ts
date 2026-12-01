import { Hono } from "hono";
import { inspectionOwnerLogin } from "../lib/auth/inspectionOwnerLogin";
import { sessionsEnforced } from "../lib/auth/deployment";
import { AUTH_BASE_PATH } from "../lib/auth/instance";
import { INSPECTION_SESSION_TTL_MINUTES, type createInspectionSessions } from "../lib/auth/inspectionSessions";
import type { AuthRuntime } from "../lib/auth/runtime";

export const INSPECTION_CONSENT_PATH = `${AUTH_BASE_PATH}/bot-inspection`;

type ConsentDeps = {
  runtime: AuthRuntime;
  sessions: ReturnType<typeof createInspectionSessions>;
  isInstalledBot: (botId: string) => Promise<boolean>;
  listInstalledBots: () => Promise<{ id: string; name: string }[]>;
  isAvailable: () => Promise<boolean>;
};

const BOT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** Mount before Better Auth's catch-all, only when the private inspection lane is configured. */
export function createInspectionConsentRoutes({ runtime, sessions, isInstalledBot, listInstalledBots, isAvailable }: ConsentDeps) {
  const routes = new Hono();
  const deployment = runtime.deployment;
  if (!deployment.sessions || !sessionsEnforced(deployment)) return routes;

  routes.get(INSPECTION_CONSENT_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      const owner = await inspectionOwnerLogin(c, runtime, sessions);
      if (typeof owner === "string") return c.json({ status: owner }, owner === "sign_in_required" ? 401 : 403);
      const [bots, available] = await Promise.all([listInstalledBots(), isAvailable()]);
      return c.json({
        bots: bots.filter((bot) => BOT_ID.test(bot.id)).map(({ id, name }) => ({ id, name })),
        available,
        durationMinutes: INSPECTION_SESSION_TTL_MINUTES,
      });
    } catch {
      return c.json({ status: "unavailable" }, 503);
    }
  });
  routes.on(["GET", "POST", "DELETE"], `${INSPECTION_CONSENT_PATH}/:botId`, async (c) => {
    c.header("Cache-Control", "no-store");
    if (c.req.method !== "GET" && c.req.header("Origin") !== deployment.baseURL) {
      return c.json({ status: "wrong_origin" }, 403);
    }
    const botId = c.req.param("botId");
    if (!BOT_ID.test(botId)) return c.json({ status: "bot_not_found" }, 404);
    try {
      const owner = await inspectionOwnerLogin(c, runtime, sessions);
      if (typeof owner === "string") return c.json({ status: owner }, owner === "sign_in_required" ? 401 : 403);

      if (c.req.method === "POST") {
        if (!await isInstalledBot(botId)) return c.json({ status: "bot_not_found" }, 404);
        if (!await isAvailable()) return c.json({ status: "unavailable" }, 503);
        const consent = await sessions.authorize(owner.accountId, botId);
        return consent
          ? c.json({ status: "connected", expiresAt: consent.expiresAt.toISOString() })
          : c.json({ status: "owner_sign_in_required" }, 403);
      }
      if (c.req.method === "DELETE") {
        return await sessions.revoke(owner.accountId, botId) ? c.body(null, 204) : c.json({ status: "owner_sign_in_required" }, 403);
      }
      const result = await sessions.lookup({ accountId: owner.accountId, userId: owner.entityId, botId, origin: deployment.baseURL });
      return result.status === "connected"
        ? c.json({ status: result.status, expiresAt: result.session.expiresAt.toISOString() })
        : c.json({ status: result.status });
    } catch {
      // A sign-in or registry failure can carry request details. Do not echo or log it.
      return c.json({ status: "unavailable" }, 503);
    }
  });
  return routes;
}
