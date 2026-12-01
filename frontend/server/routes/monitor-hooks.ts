/**
 * TASK-1712: heartbeat pings (public port, mounted before the /api/* identity
 * chain like the Grafana hook). Each heartbeat check has its own token.
 *
 * POST /api/hooks/monitors/:id/ping
 *   Authorization: Bearer <token>   (preferred)
 *   ?token=<token>                  (only for senders that can't set headers;
 *                                    it lands in proxy access logs)
 *
 * Unknown, disabled and non-heartbeat checks all answer 404, so the endpoint
 * doesn't reveal which ids exist.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { recordPing } from "../lib/monitorHeartbeat";

const CHECK_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The check's own ping token; never the service token. */
function pingToken(header: string | undefined): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return m ? m[1] : null;
}

export const monitorHookRoutes = new Hono<AppEnv>();

monitorHookRoutes.post("/api/hooks/monitors/:id/ping", async (c) => {
  const id = c.req.param("id");
  if (!CHECK_ID.test(id)) return c.json({ error: "not found" }, 404);
  const token = pingToken(c.req.header("authorization")) ?? c.req.query("token") ?? null;
  try {
    const result = await recordPing(id, token);
    if (result === "unknown") return c.json({ error: "not found" }, 404);
    if (result === "denied") return c.json({ error: "invalid token" }, 401);
    return c.json({ ok: true });
  } catch (err) {
    console.error("POST /api/hooks/monitors/:id/ping error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "failed to record ping" }, 500);
  }
});
