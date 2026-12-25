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
import { bodyLimit } from "hono/body-limit";
import type { Context } from "hono";
import type { AppEnv } from "../lib/env";
import { boundUser } from "../lib/identity/requestUser";
import { createServiceUrlResolver } from "../lib/avatarServiceUrl";
import { BOT_SLUG_RE } from "../../src/lib/botSlug";

export const avatarLiveRoutes = new Hono<AppEnv>();

/** The service's avatar ids stop at 63 characters, "bot-" included. */
const MAX_AVATAR_ID = 63;
const PORTRAIT_ERROR = { detail: "portrait must be an image up to 15 MB" };
const portraitLimit = bodyLimit({ maxSize: 15 * 1024 * 1024, onError: (c) => c.json(PORTRAIT_ERROR, 413) });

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
  const id = `bot-${slug}`;
  return BOT_SLUG_RE.test(slug) && id.length <= MAX_AVATAR_ID ? id : null;
}

async function call(c: Context<AppEnv>, path: string, init: RequestInit = {}, timeoutMs = 240_000): Promise<Response> {
  const base = await serviceUrl();
  if (!base) return c.json({ detail: "avatar_service_not_configured" }, 503);
  try {
    // The service answers only callers with this shared token (docker-compose.avatar.yml).
    const headers = new Headers(init.headers);
    const token = process.env.AVATAR_SERVICE_TOKEN;
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const res = await fetch(`${base}${path}`, { ...init, headers, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    if (res.status === 401) {
      // Ours to fix, not the visitor's: a 401 here would look like a lost sign-in.
      console.error("[api/avatar-live]", path, "the service refused AVATAR_SERVICE_TOKEN");
      return c.json({ detail: "avatar_service_token_rejected" }, 503);
    }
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

avatarLiveRoutes.put("/api/avatar-live/portraits/:bot", portraitLimit, async (c) => {
  const denied = requireUser(c);
  if (denied) return denied;
  const id = portraitId(c.req.param("bot"));
  if (!id) return c.json({ detail: "invalid_bot" }, 400);
  const bytes = await c.req.arrayBuffer();
  if (!bytes.byteLength) return c.json(PORTRAIT_ERROR, 400);
  return call(c, `/portraits/${id}`, { method: "PUT", body: bytes, headers: { "Content-Type": "application/octet-stream" } });
});

avatarLiveRoutes.delete("/api/avatar-live/portraits/:bot", async (c) => {
  const denied = requireUser(c);
  if (denied) return denied;
  const id = portraitId(c.req.param("bot"));
  if (!id) return c.json({ detail: "invalid_bot" }, 400);
  return call(c, `/portraits/${id}`, { method: "DELETE" }, 60_000);
});
