/**
 * TASK-2372: browser-origin guard for /api/* and voice WebSocket upgrades.
 *
 * BawtHub's UI is same-origin with its API on every surface (app, dev, house
 * previews, LAN addresses, the Android TV WebView), so a browser request is
 * legitimate when its Origin names the host it was sent to. Server-side
 * callers (llm-bawt, bots, hooks, curl) send no Origin and are not affected;
 * their authentication is a separate concern.
 *
 * Mode (BAWTHUB_ORIGIN_CHECK): "enforce" (default) refuses, "report" only
 * logs, "off" disables. Extra trusted origins: BAWTHUB_ALLOWED_ORIGINS, a
 * comma-separated list of exact origins (scheme://host[:port]).
 */

export type OriginCheckMode = "enforce" | "report" | "off";

export interface OriginRequest {
  method: string;
  origin: string | undefined;
  /** Believed only when the actual socket peer is an explicitly trusted proxy. */
  forwardedHost: string | undefined;
  forwardedHeadersTrusted?: boolean;
  host: string | undefined;
  secFetchSite: string | undefined;
}

export interface OriginPolicy {
  mode: OriginCheckMode;
  allowed: ReadonlySet<string>;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function parseOriginPolicy(env: Record<string, string | undefined> = process.env): OriginPolicy {
  const raw = (env.BAWTHUB_ORIGIN_CHECK ?? "").trim().toLowerCase();
  const mode: OriginCheckMode = raw === "off" || raw === "report" ? raw : "enforce";
  const allowed = new Set<string>();
  for (const entry of (env.BAWTHUB_ALLOWED_ORIGINS ?? "").split(",")) {
    const value = entry.trim();
    if (!value) continue;
    const normalized = normalizeOrigin(value);
    if (!normalized) throw new Error(`BAWTHUB_ALLOWED_ORIGINS: invalid origin ${JSON.stringify(value)}`);
    allowed.add(normalized);
  }
  return { mode, allowed };
}

/** Exact scheme://host[:port] for an http(s) origin, else null. */
export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    // Only a bare origin: no path, query or fragment.
    if (url.origin !== value.replace(/\/$/, "").toLowerCase()) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function requestHost(req: Pick<OriginRequest, "forwardedHost" | "host" | "forwardedHeadersTrusted">): string | null {
  const forwarded = req.forwardedHeadersTrusted ? req.forwardedHost?.split(",")[0] : undefined;
  const raw = (forwarded ?? req.host ?? "").trim().toLowerCase();
  return raw || null;
}

/** Why a request is refused, or null when it may proceed. */
export function originRefusal(req: OriginRequest, policy: OriginPolicy): string | null {
  if (!req.origin) {
    // Legacy browsers may omit Origin; Fetch Metadata still marks cross-site writes.
    return !SAFE_METHODS.has(req.method.toUpperCase()) && req.secFetchSite === "cross-site"
      ? "cross-site request without Origin"
      : null;
  }
  const origin = normalizeOrigin(req.origin);
  if (!origin) return `untrusted origin ${req.origin}`;
  if (policy.allowed.has(origin)) return null;
  const host = requestHost(req);
  if (host && new URL(origin).host === host) return null;
  return `cross-origin request from ${origin}`;
}

/** Applies the mode: true when the request must be refused. */
export function shouldRefuse(req: OriginRequest, policy: OriginPolicy, log: (msg: string) => void = console.warn): boolean {
  if (policy.mode === "off") return false;
  const reason = originRefusal(req, policy);
  if (!reason) return false;
  log(`[origin-guard] ${policy.mode === "enforce" ? "refused" : "would refuse"} ${req.method} (${reason})`);
  return policy.mode === "enforce";
}
