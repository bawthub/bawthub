import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { resolveLlmUrl } from "../lib/llmUrl";
import { boundUser } from "../lib/identity/requestUser";

interface Dependencies {
  baseUrl: typeof resolveLlmUrl;
  fetch: typeof fetch;
}

/** Session discovery/details share one identity binding. Authenticated identity
 * wins over LAN selected-user hints; arbitrary client parameters aren't proxied. */
export function createSessionReadRoutes(deps: Dependencies = { baseUrl: resolveLlmUrl, fetch }) {
  const routes = new Hono<AppEnv>();
  for (const path of ["/api/chat/sessions/search", "/api/chat/sessions/:sessionId/details", "/api/chat/sessions/by-message/:messageId/details"]) {
    routes.get(path, async (c) => {
      const user = boundUser(c, ...c.req.queries("user") ?? [], ...c.req.queries("user_id") ?? []);
      if (user instanceof Response) return user;
      const id = c.req.param("sessionId");
      const messageId = c.req.param("messageId");
      if ((id || messageId) && !c.req.query("bot_id")?.trim()) return c.json({ error: "A bot is required" }, 400);
      const params = new URLSearchParams({ user });
      const allowed = id || messageId ? ["bot_id", "limit", "offset"] : ["query", "bot_id", "status", "since", "sort_by", "initiated_by", "limit", "offset"];
      for (const key of allowed) {
        const value = c.req.query(key);
        if (value !== undefined) params.set(key, value);
      }
      try {
        const target = messageId ? `by-message/${encodeURIComponent(messageId)}/details` : id ? `${encodeURIComponent(id)}/details` : "search";
        const response = await deps.fetch(`${await deps.baseUrl()}/v1/sessions/${target}?${params}`, {
          signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(15000)]), cache: "no-store",
        });
        if (!response.ok) return c.json({ error: response.status === 404 || response.status === 410
          ? "This session is no longer available" : "Sessions unavailable; retry shortly" },
        response.status === 404 ? 404 : response.status === 410 ? 410 : response.status === 422 ? 400 : 502);
        return new Response(response.body, { headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" } });
      } catch {
        return c.json({ error: "Sessions unavailable; retry shortly" }, 502);
      }
    });
  }
  return routes;
}

export const sessionReadRoutes = createSessionReadRoutes();
