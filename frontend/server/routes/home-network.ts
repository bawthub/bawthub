/** Default-off home-network sign-in; mounted before the generic auth handler. */
import { Hono, type Context } from "hono";
import type { PrismaClient } from "@prisma/client";
import { serialize as serializeCookie } from "hono/utils/cookie";
import type { AuthRuntime } from "../lib/auth/runtime";
import { mintShortSession } from "../lib/auth/browserCheck";
import { proxyList } from "../lib/auth/clientIp";
import {
  HOME_SESSION_AGENT, HOME_SESSION_TTL_S, homeAuthority,
  homeRequestAllowed, homeUserAllowed, parseHomeNetwork, storedHomeNetwork,
} from "../lib/auth/homeNetwork";

type HomeDb = Pick<PrismaClient, "authSettings" | "authUser">;
const userSelect = { id: true, name: true, entityId: true, role: true, banned: true, banExpires: true } as const;

export function createHomeNetworkRoutes(runtime: AuthRuntime, db: () => HomeDb, now = Date.now) {
  const routes = new Hono();
  // Enrollment-only compatibility must not gain an alternative login.
  const active = runtime.deployment.sessions && !runtime.deployment.enroll;
  const origin = runtime.deployment.sessions ? new URL(runtime.deployment.baseURL).origin : null;
  const unavailable = () => Response.json({ error: "Home-network sign-in unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
  const refused = () => Response.json({ error: "Home-network sign-in unavailable" }, { status: 403, headers: { "cache-control": "no-store" } });
  const current = async () => {
    // Fresh settings at discovery and POST; don't admit using a cached enabled flag.
    const row = await db().authSettings.findUnique({ where: { id: "singleton" } });
    return { row, settings: storedHomeNetwork(row?.homeNetwork) };
  };
  const eligible = async (c: Context) => {
    const { settings } = await current();
    return { settings, allowed: homeRequestAllowed(c.req.raw, await runtime.clientIp(c), origin!, settings) };
  };
  const sameOrigin = (c: Context, required = false) => {
    const supplied = c.req.header("origin");
    return (!required && supplied === undefined || supplied === origin)
      && homeAuthority(c.req.header("host") ?? null) === homeAuthority(new URL(origin!).host);
  };
  const admin = async (c: Context) => {
    const session = await runtime.sessionUser(c);
    if (session.status === "unavailable") return unavailable();
    if (session.status !== "user") return c.json({ error: "Sign in first" }, 401);
    if (session.user.role !== "admin") return c.json({ error: "Admin session required" }, 403);
    if (!sameOrigin(c, c.req.method !== "GET")) return refused();
    return null;
  };
  routes.use("/api/auth/home-network/*", async (c, next) => {
    c.header("cache-control", "no-store");
    if (!active) return c.notFound();
    await next();
  });

  routes.get("/api/auth/home-network/settings", async (c) => {
    try {
      const denied = await admin(c);
      if (denied) return denied;
      const { row, settings } = await current();
      return c.json({
        scope: "database", authority: new URL(origin!).host, homeNetwork: settings,
        trustedProxies: row?.trustedProxies ?? [], revision: row?.revision ?? 0,
      });
    } catch { return unavailable(); }
  });
  routes.put("/api/auth/home-network/settings", async (c) => {
    try {
      const denied = await admin(c);
      if (denied) return denied;
      let settings: ReturnType<typeof parseHomeNetwork>;
      let trustedProxies: string[];
      try {
        const text = await c.req.text();
        if (text.length > 32_000) throw new Error("Too large");
        const input = JSON.parse(text);
        if (!input || typeof input !== "object" || Array.isArray(input)
          || Object.keys(input).some((key) => !["homeNetwork", "trustedProxies"].includes(key))) throw new Error("Invalid configuration");
        settings = parseHomeNetwork(input.homeNetwork);
        if (!Array.isArray(input.trustedProxies) || input.trustedProxies.length > 64
          || input.trustedProxies.some((entry: unknown) => typeof entry !== "string" || entry.length > 256)
          || proxyList(input.trustedProxies).invalid.length) throw new Error("Invalid proxies");
        trustedProxies = [...new Set(input.trustedProxies as string[])];
      } catch { return c.json({ error: "Invalid home-network configuration" }, 400); }
      const homeNetwork = { ...settings };
      const row = await db().authSettings.upsert({
        where: { id: "singleton" },
        create: { id: "singleton", homeNetwork, trustedProxies, revision: 1 },
        update: { homeNetwork, trustedProxies, revision: { increment: 1 } },
      });
      return c.json({ scope: "database", authority: new URL(origin!).host, homeNetwork, trustedProxies, revision: row.revision });
    } catch { return unavailable(); }
  });
  routes.get("/api/auth/home-network/users", async (c) => {
    try {
      const { settings, allowed } = await eligible(c);
      if (!allowed) return c.json({ users: [] });
      const users = await db().authUser.findMany({ select: userSelect, orderBy: { name: "asc" } });
      return c.json({ users: users.filter((user) => homeUserAllowed(user, settings, now())).map(({ id, name }) => ({ id, name })) });
    } catch { return unavailable(); }
  });

  routes.post("/api/auth/sign-in/home-network", async (c) => {
    c.header("cache-control", "no-store");
    if (!active) return c.notFound();
    try {
      if (!sameOrigin(c, true)) return refused();
      const { settings, allowed } = await eligible(c);
      if (!allowed) return refused();
      let userId: string;
      try {
        const text = await c.req.text();
        if (text.length > 1024) return refused();
        const body = JSON.parse(text);
        if (!body || typeof body !== "object" || Array.isArray(body)
          || Object.keys(body).length !== 1 || typeof body.userId !== "string"
          || !body.userId.length || body.userId.length > 256) return refused();
        userId = body.userId;
      } catch { return refused(); }
      const user = await db().authUser.findUnique({ where: { id: userId }, select: userSelect });
      if (!homeUserAllowed(user, settings, now())) return refused();
      // AuthUser is re-read at POST; never use the discovery list as authority.
      const auth = await runtime.getAuth();
      const minted = await mintShortSession(auth, user.id, new Date(now() + HOME_SESSION_TTL_S * 1000), HOME_SESSION_AGENT);
      const response = c.json({ ok: true });
      for (const cookie of minted.cookies) {
        response.headers.append("Set-Cookie", serializeCookie(cookie.name, cookie.value, {
          path: cookie.path, httpOnly: cookie.httpOnly, secure: cookie.secure,
          sameSite: cookie.sameSite, expires: new Date(cookie.expires * 1000),
        }));
      }
      return response;
    } catch { return unavailable(); }
  });
  return routes;
}
