import type { MiddlewareHandler } from "hono";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function hostname(host: string): string {
  // "[::1]:3000" → "[::1]"; "localhost:3000" → "localhost"
  if (host.startsWith("[")) return host.slice(0, host.indexOf("]") + 1).toLowerCase();
  return host.split(":")[0].toLowerCase();
}

/**
 * Where to send a page request that arrived on this computer's loopback
 * address when sign-in is bound to a canonical HTTPS origin, or null to
 * serve it. Sign-in only accepts the canonical origin (Better Auth's
 * trustedOrigins, passkey rpID), so a page loaded from localhost offers a
 * sign-in that can never succeed.
 *
 * Only browser page navigations (GET/HEAD outside /api) on a loopback Host
 * with no forwarding proxy in front are moved. API calls, assets, health
 * probes and other scripted requests, the HTTPS edge (which preserves the
 * canonical Host) and other hostnames are left alone.
 */
export function canonicalRedirectTarget(
  req: { method: string; path: string; search: string; host?: string; forwarded: boolean; navigation: boolean },
  canonicalOrigin: string | null,
): string | null {
  if (!canonicalOrigin || !canonicalOrigin.startsWith("https://")) return null;
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  if (!req.navigation) return null;
  // Machine endpoints answer where they are asked: the API and discovery
  // documents (RFC 8414 OAuth metadata lives under /.well-known).
  if (req.path === "/api" || req.path.startsWith("/api/") || req.path.startsWith("/.well-known/")) return null;
  if (req.forwarded || !req.host) return null;
  if (!LOOPBACK_HOSTS.has(hostname(req.host))) return null;
  if (LOOPBACK_HOSTS.has(new URL(canonicalOrigin).hostname)) return null;
  return `${canonicalOrigin}${req.path}${req.search}`;
}

/**
 * A browser loading a page: Sec-Fetch-Mode says so where the browser sends
 * it; otherwise a request that asks for HTML. curl, fetch() and asset loads
 * don't qualify.
 */
export function isPageNavigation(secFetchMode: string | undefined, accept: string | undefined): boolean {
  if (secFetchMode) return secFetchMode === "navigate";
  return /\btext\/html\b/i.test(accept ?? "");
}

export function canonicalOriginRedirect(canonicalOrigin: string | null): MiddlewareHandler {
  return async (c, next) => {
    const url = new URL(c.req.url);
    const target = canonicalRedirectTarget({
      method: c.req.method,
      path: url.pathname,
      search: url.search,
      host: c.req.header("host"),
      forwarded: Boolean(c.req.header("x-forwarded-host") || c.req.header("x-forwarded-proto") || c.req.header("forwarded")),
      navigation: isPageNavigation(c.req.header("sec-fetch-mode"), c.req.header("accept")),
    }, canonicalOrigin);
    if (target) return c.redirect(target, 302);
    await next();
  };
}
