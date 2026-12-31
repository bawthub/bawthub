import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function hostname(host: string): string {
  // "[::1]:3000" → "[::1]"; "localhost:3000" → "localhost"
  if (host.startsWith("[")) return host.slice(0, host.indexOf("]") + 1).toLowerCase();
  return host.split(":")[0].toLowerCase();
}

/**
 * Where a page request that arrived on this computer's loopback address could
 * go when sign-in is bound to a canonical HTTPS origin, or null to serve it.
 * Password sign-in works at both (instance.ts, loopbackOrigins); passkeys and
 * providers need the canonical one.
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

/** Set while the HTTPS address doesn't answer this browser; it is tried again after an hour. */
const STAY_COOKIE = "bawthub-stay-local";
const PROBE_MS = 4000;

/**
 * Only this browser knows whether it can reach the HTTPS address: its name may
 * not be in DNS yet, the router may hide it, or the certificate may be missing.
 * So the page loads BawtHub's icon from there, then moves or stays. Unlike a
 * fetch, an image tells an error page (a proxy with nothing behind it) from
 * BawtHub, and sends no Origin, which originGuard.ts would refuse. The setup
 * code is in the URL's fragment, which only the page can carry along.
 */
function movePage(target: string, origin: string): string {
  const js = (value: string) => JSON.stringify(value).replace(/</g, "\\u003c");
  const attr = target.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>BawtHub</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;color:#e2e8f0;font-family:system-ui,sans-serif">
<p>Opening BawtHub…</p>
<noscript><p>Open <a style="color:#22d3ee" href="${attr}">${attr}</a></p></noscript>
<script>
var icon = new Image(), done = false;
function settle(answered) {
  if (done) return;
  done = true;
  if (answered) return location.replace(${js(target)} + location.hash);
  document.cookie = "${STAY_COOKIE}=1; path=/; max-age=3600; samesite=lax";
  // With cookies off a reload would only ask again, forever.
  if (document.cookie.includes("${STAY_COOKIE}=")) location.reload();
  else document.querySelector("p").textContent = "BawtHub needs cookies. Allow them for this address, then reload.";
}
icon.onload = function () { settle(true); };
icon.onerror = function () { settle(false); };
setTimeout(settle, ${PROBE_MS}, false);
// Never a copy this browser kept from before.
icon.src = ${js(`${origin}/icon-192.png?check=`)} + Date.now();
</script>
</body>
</html>`;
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
    if (target && canonicalOrigin && !getCookie(c, STAY_COOKIE)) {
      return c.html(movePage(target, canonicalOrigin), 200, { "cache-control": "no-store" });
    }
    await next();
  };
}
