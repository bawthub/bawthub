/**
 * POST /internal/auth/mcp-introspect (TASK-2426): llm-bawt's MCP server asks
 * whether an OAuth bearer an MCP client presented is valid for it. Internal
 * port only, and always behind the service token. With sessions enforced the
 * port's service-auth middleware checks it; in enroll mode the port runs none,
 * so this route runs the same middleware itself (TASK-2897). 404 when sessions
 * are off or no MCP resources are configured.
 *
 * Body {token}; answers {active:false} or {active:true, entityId, clientId,
 * scope, resource, exp}. See lib/auth/mcpIntrospect.ts.
 */
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AuthRuntime } from "../lib/auth/runtime";
import { AuthUnavailable } from "../lib/auth/secrets";
import { introspectMcpToken } from "../lib/auth/mcpIntrospect";
import { verifiedServiceCaller } from "../lib/identity/serviceCaller";
import { createServiceAuth } from "../middleware/serviceAuth";

const MAX_TOKEN_LENGTH = 4096;
const PATH = "/internal/auth/mcp-introspect";

export function createMcpIntrospectRoutes(runtime: AuthRuntime, prisma: () => Pick<PrismaClient, "authUser" | "authPersonalToken">) {
  const routes = new Hono();
  const requireServiceToken = createServiceAuth({ sessions: true, requireToken: true });
  routes.use(PATH, async (c, next) => {
    const deployment = runtime.deployment;
    if (!deployment.sessions || !deployment.mcpResources?.length) return c.notFound();
    // Already verified by the port's middleware (sessions enforced).
    if (verifiedServiceCaller(c)) return next();
    return requireServiceToken(c, next);
  });
  routes.post(PATH, async (c) => {
    const deployment = runtime.deployment;
    if (!deployment.sessions || !deployment.mcpResources?.length) return c.notFound();
    if (!verifiedServiceCaller(c)) return c.json({ error: "The service token is required", code: "service_token_required" }, 401);
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null;
    const token = typeof body?.token === "string" ? body.token : "";
    if (!token || token.length > MAX_TOKEN_LENGTH) return c.json({ active: false });
    try {
      const auth = await runtime.getAuth();
      return c.json(await introspectMcpToken(auth, prisma(), deployment.mcpResources, token), 200, { "Cache-Control": "no-store" });
    } catch (err) {
      if (err instanceof AuthUnavailable) return c.json({ error: "Sign-in is unavailable", code: "auth_unavailable" }, 503);
      throw err;
    }
  });
  return routes;
}
