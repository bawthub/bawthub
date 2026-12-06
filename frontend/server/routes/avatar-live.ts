/**
 * Live photoreal avatar (TASK-2825): signaling proxy to the optional AVTR-1
 * service (docker-compose.avatar.yml). The URL is the global runtime setting
 * `avatarServiceUrl` (Settings → System), falling back to env AVATAR_SERVICE_URL. Media flows browser <-> service over
 * WebRTC on the LAN; only small JSON/SDP and portrait uploads pass through here.
 *
 *   GET    /api/avatar-live/health            service + renderer state ({configured:false} when unset)
 *   POST   /api/avatar-live/warm              load the renderer ahead of a session
 *   POST   /api/avatar-live/offer             {sdp,type,bot} -> SDP answer
 *   POST   /api/avatar-live/session/stop      end the active session
 *   GET    /api/avatar-live/portraits/:bot    the bot's portrait image (404 when none)
 *   PUT    /api/avatar-live/portraits/:bot    upload a portrait photo (raw image body)
 *   DELETE /api/avatar-live/portraits/:bot    remove it
 */
import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../lib/env";
import { boundUser } from "../lib/identity/requestUser";
import { createServiceUrlResolver } from "../lib/avatarServiceUrl";

export const avatarLiveRoutes = new Hono<AppEnv>();

const BOT_RE = /^[a-z0-9][a-z0-9_-]{0,58}$/;
const MAX_PORTRAIT = 15 * 1024 * 1024;

/** Settings-backed URL with env fallback; tests swap the resolver. */
let resolver: { get(): Promise<string | null> } = createServiceUrlResolver();

export function setServiceUrlResolverForTest(next: { get(): Promise<string | null> } | null): void {
  resolver = next ?? createServiceUrlResolver();
}

export function serviceUrl(): Promise<string | null> {
  return resolver.get();
}

/** The service's avatar id for a bot: a fixed prefix keeps bots apart from stock avatars. */
export function portraitId(bot: string): string | null {
  const slug = bot.trim().toLowerCase();
  return BOT_RE.test(slug) ? `bot-${slug}` : null;
}

async function call(c: Context<AppEnv>, path: string, init: RequestInit = {}, timeoutMs = 240_000): Promise<Response> {
  const base = await serviceUrl();
  if (!base) return c.json({ detail: "avatar_service_not_configured" }, 503);
  try {
    const res = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    const type = res.headers.get("content-type") ?? "application/json";
    return new Response(res.body, { status: res.status, headers: { "Content-Type": type, "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[api/avatar-live]", path, error instanceof Error ? error.name : "unknown");
    return c.json({ detail: "avatar_service_unavailable" }, 503);
  }
}

function requireUser(c: Context<AppEnv>): Response | null {
  const user = boundUser(c);
  return user instanceof Response ? user : null;
}

avatarLiveRoutes.get("/api/avatar-live/health", async (c) => {
  const denied = requireUser(c);
  if (denied) return denied;
  if (!(await serviceUrl())) return c.json({ configured: false });
  const res = await call(c, "/health", {}, 5_000);
  if (!res.ok) return c.json({ configured: true, reachable: false });
  const body = await res.json() as Record<string, unknown>;
  return c.json({ configured: true, reachable: true, ...body });
});

avatarLiveRoutes.post("/api/avatar-live/warm", async (c) => {
  const denied = requireUser(c);
  return denied ?? call(c, "/warm", { method: "POST" });
});

avatarLiveRoutes.post("/api/avatar-live/offer", async (c) => {
  const denied = requireUser(c);
  if (denied) return denied;
  const body = await c.req.json().catch(() => null) as { sdp?: unknown; type?: unknown; bot?: unknown; background?: unknown } | null;
  const id = typeof body?.bot === "string" ? portraitId(body.bot) : null;
  if (!body || typeof body.sdp !== "string" || body.type !== "offer" || !id || body.sdp.length > 100_000) {
    return c.json({ detail: "invalid_offer" }, 400);
  }
  const payload: Record<string, string> = { sdp: body.sdp, type: "offer", avatar_id: id };
  if (typeof body.background === "string" && /^[a-z0-9_-]{1,64}$/.test(body.background)) payload.background_id = body.background;
  return call(c, "/offer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
});

avatarLiveRoutes.post("/api/avatar-live/session/stop", async (c) => {
  const denied = requireUser(c);
  if (denied) return denied;
  const sid = c.req.query("session_id");
  if (sid !== undefined && !/^s\d{1,12}$/.test(sid)) return c.json({ detail: "invalid_session" }, 400);
  return call(c, sid ? `/session/stop?session_id=${sid}` : "/session/stop", { method: "POST" }, 15_000);
});

avatarLiveRoutes.get("/api/avatar-live/portraits/:bot", async (c) => {
  const denied = requireUser(c);
  if (denied) return denied;
  const id = portraitId(c.req.param("bot"));
  if (!id) return c.json({ detail: "invalid_bot" }, 400);
  return call(c, `/portraits/${id}.png`, {}, 10_000);
});

avatarLiveRoutes.put("/api/avatar-live/portraits/:bot", async (c) => {
  const denied = requireUser(c);
  if (denied) return denied;
  const id = portraitId(c.req.param("bot"));
  if (!id) return c.json({ detail: "invalid_bot" }, 400);
  const declared = Number(c.req.header("content-length") ?? 0);
  if (declared > MAX_PORTRAIT) return c.json({ detail: "portrait must be an image up to 15 MB" }, 400);
  const bytes = await c.req.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > MAX_PORTRAIT) return c.json({ detail: "portrait must be an image up to 15 MB" }, 400);
  return call(c, `/portraits/${id}`, { method: "PUT", body: bytes, headers: { "Content-Type": "application/octet-stream" } });
});

avatarLiveRoutes.delete("/api/avatar-live/portraits/:bot", async (c) => {
  const denied = requireUser(c);
  if (denied) return denied;
  const id = portraitId(c.req.param("bot"));
  if (!id) return c.json({ detail: "invalid_bot" }, 400);
  return call(c, `/portraits/${id}`, { method: "DELETE" }, 60_000);
});
