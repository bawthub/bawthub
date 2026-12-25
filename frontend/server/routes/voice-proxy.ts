import { Hono, type Context } from "hono";
import httpProxy from "http-proxy";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { AppEnv } from "../lib/env";
import { voiceProxyToken } from "../lib/auth/voiceProxyToken";
import { requestUser, requestUserIsAdmin } from "../lib/identity/requestUser";
import { verifiedServiceCaller } from "../lib/identity/serviceCaller";
import { refuseUpgrade, upgradeRequest } from "../lib/streamSocket";

export { voiceProxyToken };

/**
 * Proxy credential (TASK-2235). The voice backend may require it so routes
 * that bypass this proxy cannot skip sign-in. Injected only when
 * BAWTHUB_VOICE_PROXY_TOKEN_FILE explicitly names a seed (bundled/internal
 * backends); an external voice URL never receives it. Only a domain-separated
 * derived credential is sent, never that seed. A caller-supplied copy
 * is always stripped.
 */
export const VOICE_PROXY_TOKEN_HEADER = "x-bawthub-voice-proxy-token";

/**
 * Signed-in non-admin user an admitted upgrade is pinned to (TASK-2373). Set
 * only by this proxy, beside the proxy token; a caller-supplied copy is always
 * stripped. Realtime carries user_id inside the socket, so the backend checks
 * it against this header instead.
 */
export const VOICE_USER_HEADER = "x-bawthub-voice-user";

/**
 * Hop-by-hop headers (RFC 9110 §7.6.1) describe the caller's own connection
 * and are never forwarded (TASK-2429). The dev Vite proxy sends
 * `Connection: close`; forwarding it made every audition upstream close its
 * socket after the body, which is the condition that crashed Node's bundled
 * undici.
 */
const HOP_BY_HOP = ["connection", "keep-alive", "proxy-connection", "te", "trailer", "upgrade"];

export function stripHopByHop(headers: Headers): void {
  const named = (headers.get("connection") ?? "").split(",").map((name) => name.trim().toLowerCase());
  for (const name of [...HOP_BY_HOP, ...named]) if (name) headers.delete(name);
}

/**
 * The caller's credentials and identity (sign-in cookie, bearer, the identity
 * proxy's headers, our own caller headers) are for BawtHub only. The voice
 * backend may be external, so none of them are forwarded; it learns the caller
 * from what this proxy sets itself.
 */
const PRIVATE_HEADER = new RegExp(
  "^(cookie|authorization|proxy-authorization|x-forwarded-(email|user|groups|preferred-username|access-token)" +
    "|(x-auth-request|remote|x-agent|x-entity|x-llm-bawt|x-bawthub)-.*)$",
  "i",
);

export function isPrivateHeader(name: string): boolean {
  return PRIVATE_HEADER.test(name);
}

/** Tenant-only upstream; no ambient fallback to a LAN or production host. */
const upstream = process.env.BAWTHUB_VOICE_BACKEND_URL;
const voiceProxy = upstream
  ? httpProxy.createProxyServer({ target: upstream, ws: true, changeOrigin: true })
  : null;

export const voiceProxyRoutes = new Hono<AppEnv>();

// Installed capability, not a health probe. Do not expose the upstream URL or
// report a configured voice service as absent just because it is restarting.
voiceProxyRoutes.get("/api/chat/voice-capability", (c) =>
  c.json({ configured: !!upstream }, 200, { "Cache-Control": "no-store" }),
);
/** Who is calling, for the voice route policy. */
export interface VoiceCaller {
  admin: boolean;
  user: string | null;
}

/** Service callers and operators (see requestUserIsAdmin) are admin. */
export function voiceCaller(c: Context): VoiceCaller {
  return {
    admin: !!verifiedServiceCaller(c) || requestUserIsAdmin(c),
    user: requestUser(c),
  };
}

// Explicit reads whose deployed llm-bawt handler scopes by user_id (TASK-2279).
// By-ID message reads and ignored-message previews still cannot be scoped.
const MEMORY_READS = new Set([
  "/v1/memory/history",
  "/v1/memory/stats",
  "/v1/memory/preview/recent",
  "/v1/memory/preview/minutes",
]);

function under(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * Whose records a proxied voice-backend request may read (TASK-2264); who may
 * use the route at all is VOICE_RULES in lib/auth/routeRules.ts. `path` is the
 * normalized upstream path (/v1/...). Admins pass unchanged. Others: supported
 * memory reads and user-profile lists are pinned to the caller. Bot reads
 * require the exact list or an explicitly bot-typed detail path; a query
 * selector cannot override an ambiguous/user path. Other profile subroutes and
 * unscoped memory reads are refused.
 * Returns the query to forward, or null to refuse with 403.
 */
export function voiceRoutePolicy(
  path: string,
  search: URLSearchParams,
  caller: VoiceCaller,
): URLSearchParams | null {
  if (caller.admin) return search;
  // The backend router percent-decodes the path (an encoded "/" included)
  // before matching, so classify the decoded form; refuse anything whose
  // decoding is malformed or still carries URL syntax.
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (/[?#\\%]/.test(decoded) || decoded !== new URL(decoded, "http://voice").pathname) return null;
  path = decoded;
  // Repeated selectors are read differently here (first) and by FastAPI (last).
  for (const key of ["user_id", "entity_type", "entity_id", "bot_id"]) {
    if (search.getAll(key).length > 1) return null;
  }
  // TASK-2373: per-user voice sockets speak only as the signed-in caller.
  if (path === "/v1/tts/chat/turns" || path === "/v1/realtime" || path === "/v1/calls/windows") {
    if (!caller.user) return null;
    if (path === "/v1/realtime") return search;
    const turns = new URLSearchParams(search);
    turns.set("user_id", caller.user);
    return turns;
  }
  const memory = under(path, "/v1/memory");
  const profiles = under(path, "/v1/profiles");
  if (!memory && !profiles) return search;
  if (!caller.user) return null;
  const pinned = new URLSearchParams(search);
  if (memory) {
    if (!MEMORY_READS.has(path)) return null;
    pinned.set("user_id", caller.user);
    return pinned;
  }
  // Backend path routes may ignore query selectors (and auto-detect user
  // before bot for a one-ID route). Admit only shapes with unambiguous scope.
  const entityType = (pinned.get("entity_type") ?? "").trim().toLowerCase();
  if (path === "/v1/profiles") {
    if (entityType === "bot") {
      pinned.set("entity_type", "bot");
      return pinned;
    }
    if (entityType && entityType !== "user") return null;
    pinned.set("entity_type", "user");
    pinned.set("entity_id", caller.user);
    return pinned;
  }
  const detail = /^\/v1\/profiles\/([^/]+)\/([^/]+)$/.exec(path);
  if (!detail || detail[1].toLowerCase() !== "bot" || !detail[2].trim()
      || (entityType && entityType !== "bot")) return null;
  pinned.set("entity_type", "bot");
  return pinned;
}

voiceProxyRoutes.all("/api/v1/*", async (c) => {
  if (!upstream) return c.json({ error: "Voice backend not configured" }, 503);
  const url = new URL(c.req.path.slice(4) + new URL(c.req.url).search, upstream);
  const search = voiceRoutePolicy(url.pathname, url.searchParams, voiceCaller(c));
  if (!search) return c.json({ error: "Admin role required", code: "admin_required" }, 403);
  url.search = search.toString();
  const response = await forwardToVoice(c, url);
  // Open before anyone is signed in, for first-run setup: say only what works.
  const signedOut = !requestUser(c) && !verifiedServiceCaller(c);
  return url.pathname === "/v1/tts/providers" && signedOut && response.ok ? providerHealth(response) : response;
});

/** Which voice providers work, without their addresses, keys or errors. */
async function providerHealth(response: Response): Promise<Response> {
  const status = await response.json().catch(() => null) as
    { default_provider?: unknown; providers?: { name?: unknown; healthy?: unknown; configured?: unknown }[] } | null;
  const providers = Array.isArray(status?.providers) ? status.providers : [];
  return Response.json({
    default_provider: status?.default_provider,
    providers: providers.map(({ name, healthy, configured }) => ({ name, healthy, configured })),
  }, { headers: { "Cache-Control": "no-store" } });
}

async function forwardToVoice(c: Context<AppEnv>, url: URL) {
  try {
    // A Request clone preserves streaming bodies and headers; no buffering of
    // references or audio. The voice backend owns these /v1/ routes.
    const forwarded = new Request(url, c.req.raw);
    stripHopByHop(forwarded.headers);
    for (const name of [...forwarded.headers.keys()]) if (isPrivateHeader(name)) forwarded.headers.delete(name);
    const token = voiceProxyToken();
    if (token) forwarded.headers.set(VOICE_PROXY_TOKEN_HEADER, token);
    const upstreamResponse = await fetch(forwarded, { redirect: "manual" });
    // fetch() responses have immutable headers, and Hono merges headers set by
    // earlier middleware (CORS, auth) into the handler response. Re-wrap the
    // still-streaming body with mutable headers or every proxied call 500s.
    const response = new Response(upstreamResponse.body, upstreamResponse);
    response.headers.delete("set-cookie"); // the voice backend sets nothing on BawtHub's own origin
    return response;
  } catch {
    return c.json({ error: "Voice backend unavailable" }, 503);
  }
}

/** Decides whether a raw upgrade request may reach the voice backend. */
export type UpgradeAdmission = (request: IncomingMessage) => Promise<boolean>;

/**
 * An admission check that runs `gate` (a Hono app carrying the same /api/*
 * identity middleware as the main app) on the upgrade request. A raw Node
 * upgrade never passes through Hono, so without this the WebSocket proxy
 * would skip every guard (TASK-2206). Admitted only when the gate's terminal
 * handler is reached (2xx); any guard refusal or error refuses the upgrade.
 */
export function honoGateAdmission(gate: { fetch: Hono["fetch"] }): UpgradeAdmission {
  return async (request) => {
    try {
      const response = await gate.fetch(
        upgradeRequest(request), // throws on malformed headers or Host: refused
        { incoming: request, outgoing: undefined },
      );
      if (response.status < 200 || response.status >= 300) return false;
      // The gate names the user to pin (TASK-2373); the handler has already
      // stripped any caller-supplied value.
      const user = response.headers.get(VOICE_USER_HEADER);
      if (user) request.headers[VOICE_USER_HEADER] = user;
      return true;
    } catch {
      return false;
    }
  };
}

/**
 * Live calls this process is carrying (TASK-3076). A call's realtime socket
 * runs through this server, so replacing the container ends the call; the dev
 * autoload reads this count and waits for zero before it swaps the frontend.
 */
let liveCalls = 0;
export const LIVE_CALLS_PATH = "/api/health/live-calls";
export function liveCallCount(): number {
  return liveCalls;
}

function trackLiveCall(path: string, socket: Duplex): void {
  if (path !== "/v1/realtime" && !path.startsWith("/v1/realtime?")) return;
  liveCalls += 1;
  // Either side hanging up ends the call: the caller's FIN ("end"), the voice
  // backend's, which the proxy passes on by ending our write side ("finish"),
  // or the socket closing. A proxy hop can hold the other half open, so the
  // first of the three counts it down.
  let open = true;
  const ended = () => {
    if (open) liveCalls -= 1;
    open = false;
  };
  socket.once("end", ended);
  socket.once("finish", ended);
  socket.once("close", ended);
}

/**
 * The live-call count for the host only: answered on a loopback connection
 * (`docker exec … curl localhost`), 404 to anyone else, so it reveals nothing
 * about call activity to the network.
 */
export function liveCallRoutes() {
  const routes = new Hono<AppEnv>();
  routes.get(LIVE_CALLS_PATH, (c) => {
    const remote = (c.env as { incoming?: IncomingMessage } | undefined)?.incoming?.socket.remoteAddress ?? "";
    if (!/^(127\.|::1$|::ffff:127\.)/.test(remote)) return c.notFound();
    return c.json({ calls: liveCalls }, 200, { "Cache-Control": "no-store" });
  });
  return routes;
}

/**
 * The public server's upgrade listener. `admit` decides whether the request
 * may pass; a refused upgrade gets 401.
 */
export function createVoiceUpgradeHandler(admit: UpgradeAdmission) {
  return (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (!request.url?.startsWith("/api/v1/") || !voiceProxy) {
      socket.destroy();
      return;
    }
    const forward = () => {
      request.url = request.url!.slice(4);
      for (const name of Object.keys(request.headers)) {
        // The pinned user was set by the gate; a caller's copy is gone by now.
        if (name !== VOICE_USER_HEADER && isPrivateHeader(name)) delete request.headers[name];
      }
      let token: string | null;
      try {
        token = voiceProxyToken();
      } catch {
        refuseUpgrade(socket, "503 Service Unavailable");
        return;
      }
      if (token) request.headers[VOICE_PROXY_TOKEN_HEADER] = token;
      trackLiveCall(request.url!, socket);
      voiceProxy.ws(request, socket, head);
    };
    delete request.headers[VOICE_USER_HEADER];
    const swallow = () => {};
    socket.on("error", swallow);
    // Promise.resolve().then: even a synchronously throwing admit fails closed.
    Promise.resolve().then(() => admit(request)).then(
      (ok) => {
        socket.off("error", swallow);
        if (socket.destroyed) return;
        if (ok) forward();
        else refuseUpgrade(socket, "401 Unauthorized");
      },
      () => refuseUpgrade(socket, "401 Unauthorized"),
    );
  };
}

voiceProxy?.on("error", (_error, _request, target) => {
  if ("destroy" in target) target.destroy();
});

// http-proxy ties the two sockets together only once the backend answers. A
// caller gone before that would leave the backend connection open (TASK-3967).
voiceProxy?.on("proxyReqWs", (proxyReq, _request, socket) => {
  const abandon = () => proxyReq.destroy();
  socket.once("close", abandon);
  proxyReq.once("upgrade", (response) => {
    socket.off("close", abandon);
    delete response.headers["set-cookie"];
  });
});
