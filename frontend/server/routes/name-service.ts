/**
 * Settings › Name service (TASK-3041): the names an install name service has
 * issued under its operator's domain, and the policy for new ones. Only the
 * owner (requestUserIsAdmin) reads or changes anything; the admin token stays
 * server side (lib/nameService.ts).
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import { requestUserIsAdmin } from "../lib/identity/requestUser";
import {
  DEFAULT_NAME_SERVICE_URL, NameServiceFailure, nameService, type NamePolicy,
} from "../lib/nameService";

export const nameServiceRoutes = new Hono<AppEnv>();

const OWNER_ONLY = { error: "Only the owner can manage the name service" } as const;

function failure(c: Context<AppEnv>, err: unknown) {
  if (err instanceof NameServiceFailure) {
    const status = err.code === "invalid" ? 400 : err.code === "not_found" ? 404 : err.code === "deleted" ? 409
      : err.code === "not_connected" ? 409 : 502;
    return c.json({ error: err.code }, status);
  }
  console.error("name service route error:", err instanceof Error ? err.name : "unknown");
  return c.json({ error: "unreachable" }, 502);
}

async function readReason(c: Context<AppEnv>): Promise<string | null> {
  const body = (await c.req.json().catch(() => null)) as { reason?: unknown } | null;
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  return reason && reason.length <= 500 ? reason : null;
}

nameServiceRoutes.get("/api/system/name-service", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json(OWNER_ONLY, 403);
  let conn;
  try {
    conn = await nameService.connection();
  } catch (err) {
    return failure(c, err);
  }
  if (!conn) return c.json({ connected: false, url: DEFAULT_NAME_SERVICE_URL });
  try {
    const [list, policy] = await Promise.all([nameService.list(conn), nameService.policy(conn)]);
    return c.json({ connected: true, url: conn.url, list, policy });
  } catch (err) {
    const code = err instanceof NameServiceFailure ? err.code : "unreachable";
    // `problem`, not `error`: the page still shows the connection form.
    return c.json({ connected: true, url: conn.url, problem: code });
  }
});

nameServiceRoutes.put("/api/system/name-service/connection", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json(OWNER_ONLY, 403);
  const body = (await c.req.json().catch(() => null)) as { url?: unknown; token?: unknown } | null;
  try {
    await nameService.connect({ url: body?.url, token: body?.token });
    return c.json({ ok: true });
  } catch (err) {
    return failure(c, err);
  }
});

nameServiceRoutes.put("/api/system/name-service/policy", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json(OWNER_ONLY, 403);
  const body = (await c.req.json().catch(() => null)) as { policy?: NamePolicy } | null;
  if (!body?.policy || typeof body.policy !== "object") return c.json({ error: "invalid" }, 400);
  try {
    return c.json({ policy: await nameService.setPolicy(body.policy) });
  } catch (err) {
    return failure(c, err);
  }
});

nameServiceRoutes.post("/api/system/name-service/names/:id/suspend", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json(OWNER_ONLY, 403);
  const reason = await readReason(c);
  if (!reason) return c.json({ error: "reason_required" }, 400);
  try {
    await nameService.suspend(c.req.param("id"), reason);
    return c.json({ ok: true });
  } catch (err) {
    return failure(c, err);
  }
});

nameServiceRoutes.post("/api/system/name-service/names/:id/restore", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json(OWNER_ONLY, 403);
  try {
    await nameService.restore(c.req.param("id"));
    return c.json({ ok: true });
  } catch (err) {
    return failure(c, err);
  }
});

// TASK-3220: frees the name for anyone to claim (deletes a live one first).
nameServiceRoutes.post("/api/system/name-service/names/:id/release", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json(OWNER_ONLY, 403);
  try {
    await nameService.release(c.req.param("id"));
    return c.json({ ok: true });
  } catch (err) {
    return failure(c, err);
  }
});

nameServiceRoutes.delete("/api/system/name-service/names/:id", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json(OWNER_ONLY, 403);
  const reason = await readReason(c);
  if (!reason) return c.json({ error: "reason_required" }, 400);
  try {
    await nameService.remove(c.req.param("id"), reason);
    return c.json({ ok: true });
  } catch (err) {
    return failure(c, err);
  }
});
