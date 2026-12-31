/**
 * POST /internal/auth/browser-check-link (TASK-1659, TASK-5023): a one-use
 * link to a short-lived, non-admin browser session for a bot's UI check.
 * Internal port only, and only with sign-in sessions on, where the port
 * already requires the service token; the route also requires a verified bot
 * caller (X-Agent-Bot-Id), so every session is attributed. The link is opened
 * on the public port (routes/auth.ts). See lib/auth/browserCheck.ts.
 */
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AuthRuntime } from "../lib/auth/runtime";
import { AuthUnavailable } from "../lib/auth/secrets";
import { BrowserCheckError, issueBrowserCheckLink } from "../lib/auth/browserCheck";
import { verifiedServiceCaller } from "../lib/identity/serviceCaller";

export function createBrowserCheckRoutes(runtime: AuthRuntime, prisma: () => Pick<PrismaClient, "authUser" | "authVerification">) {
  const routes = new Hono();
  routes.post("/internal/auth/browser-check-link", async (c) => {
    if (!runtime.deployment.sessions) return c.notFound();
    const caller = verifiedServiceCaller(c);
    if (caller?.kind !== "bot") {
      return c.json({ error: "A verified bot caller (X-Agent-Bot-Id with the service token) is required", code: "bot_caller_required" }, 403);
    }
    try {
      return c.json(await issueBrowserCheckLink(await runtime.getAuth(), prisma(), caller.botId), 201);
    } catch (err) {
      if (err instanceof BrowserCheckError) return c.json({ error: err.message, code: err.code }, err.status);
      if (err instanceof AuthUnavailable) return c.json({ error: "Sign-in is unavailable", code: "auth_unavailable" }, 503);
      throw err;
    }
  });
  return routes;
}
