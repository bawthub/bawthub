import { Hono } from "hono";
import { createLlmServiceCall, defaultLlmServiceDeps } from "../lib/auth/llmServiceClient";
import type { AppEnv } from "../lib/env";
import { boundUser, requestUser, userRequired } from "../lib/identity/requestUser";
import { contextRequestHost } from "../lib/originRequest";
import { mayUse } from "../middleware/routeGuard";

const call = createLlmServiceCall(
  defaultLlmServiceDeps, "/internal/profile-summary",
  { unreachable: "unavailable", timeout: "timeout", badResponse: "bad_response", upstream503: new Set() },
  (code) => new Error(code),
  { timeoutMs: 55_000, redirect: "error", handledStatuses: new Set([502, 503, 504]) },
);

export function createProfileSummaryRoutes(regenerate = (entityType: "user" | "bot", entityId: string) =>
  call("POST", "/regenerate", { entity_type: entityType, entity_id: entityId }),
) {
  const routes = new Hono<AppEnv>();
  routes.post("/api/chat/profile-summary/regenerate", async (c) => {
    c.header("Cache-Control", "no-store");
    const rawOrigin = c.req.header("origin");
    const origin = URL.canParse(rawOrigin ?? "") ? new URL(rawOrigin!) : null;
    if (!origin || origin.origin !== rawOrigin || origin.host !== contextRequestHost(c)
      || !["http:", "https:"].includes(origin.protocol)
      || c.req.header("sec-fetch-site") === "cross-site") {
      return c.json({ error: "Same-origin request required." }, 403);
    }
    const body = await c.req.json<{ entity_type?: unknown; entity_id?: unknown }>().catch(() => null);
    if (typeof body?.entity_id !== "string" || !body.entity_id.trim()
      || (body.entity_type !== "user" && body.entity_type !== "bot")) {
      return c.json({ error: "A profile is required." }, 400);
    }
    // First-run setup may edit a profile with no user chosen; this always needs one.
    if (!requestUser(c)) return userRequired(c);
    const entityType = body.entity_type;
    let entityId = body.entity_id.trim();
    // Whoever may edit a profile may summarize it; anyone may summarize their own.
    if (!mayUse(c, "PATCH", `/api/chat/proxy/v1/profiles/${entityType}/${encodeURIComponent(entityId)}`)) {
      if (entityType === "bot") return c.json({ error: "Only an admin can do this" }, 403);
      const own = boundUser(c, entityId);
      if (own instanceof Response) return own;
      entityId = own;
    }

    try {
      const reply = await regenerate(entityType, entityId);
      if (reply.status === 200) return c.json(reply.body);
      const detail = (reply.body as { detail?: unknown } | null)?.detail;
      if (reply.status === 404 && detail === "Not Found") {
        return c.json({ error: "Summary regeneration is not available on this backend yet." }, 503);
      }
      if (reply.status === 404 || reply.status === 409 || reply.status === 502
        || reply.status === 503 || reply.status === 504) {
        return c.json({ error: typeof detail === "string" ? detail : "Could not regenerate the profile summary." }, reply.status);
      }
    } catch (err) {
      if (err instanceof Error && err.message === "timeout") {
        return c.json({ error: "Could not confirm the save in time. Refresh the profile before retrying." }, 504);
      }
    }
    return c.json({ error: "Could not confirm the summary save. Refresh the profile before retrying." }, 503);
  });
  return routes;
}

export const profileSummaryRoutes = createProfileSummaryRoutes();
