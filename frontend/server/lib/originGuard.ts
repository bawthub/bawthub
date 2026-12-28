/**
 * TASK-2372: browser-origin guard for /api/* and voice WebSocket upgrades.
 *
 * BawtHub's UI is same-origin with its API on every surface (app, dev, house
 * previews, LAN addresses, the Android TV WebView), so a browser request is
 * legitimate when its Origin names the host it was sent to. Server-side
 * callers (llm-bawt, bots, hooks, curl) send no Origin and are not affected;
 * their authentication is a separate concern.
 *
 * Without sign-in, an Origin that names its host proves nothing: any website
 * can point its own name at this address (DNS rebinding) and be same-origin.
 * So the host itself must be one a website can't have: an IP address, a
 * local-only name, or one this install is configured with.
 *
 * Mode (BAWTHUB_ORIGIN_CHECK): "enforce" (default) refuses, "report" only
 * logs, "off" disables. Extra trusted origins: BAWTHUB_ALLOWED_ORIGINS, a
 * comma-separated list of exact origins (scheme://host[:port]).
 */

import { normalizeIp } from "./auth/clientIp";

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
  /** Public names this install answers to, or null when sign-in makes any name safe. */
  hosts: ReadonlySet<string> | null;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Settings that hold the address people open, in the order the installer prefers them. */
const ADDRESS_SETTINGS = ["BAWTHUB_AUTH_URL", "LLM_BAWT_PUBLIC_ORIGIN", "AGENT_ORIGIN"] as const;

/**
 * The address this install is configured to be opened at; never taken from a
 * request. The first setting that is filled in decides: null when it can't be
 * read, never the next one. A default port (`:443`) is dropped.
 */
export function publicOrigin(env: Record<string, string | undefined> = process.env): string | null {
  const value = ADDRESS_SETTINGS.map((name) => env[name]?.trim()).find(Boolean);
  return value && URL.canParse(value) ? normalizeOrigin(new URL(value).origin) : null;
}

export function parseOriginPolicy(
  env: Record<string, string | undefined> = process.env, signInRequired = false,
): OriginPolicy {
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
  if (signInRequired) return { mode, allowed, hosts: null };
  const own = ADDRESS_SETTINGS.map((name) => normalizeOrigin(env[name]?.trim() ?? "")).filter((origin) => origin !== null);
  return { mode, allowed, hosts: new Set([...allowed, ...own].map((origin) => new URL(origin).hostname)) };
}

/** Names public DNS never resolves, so no website can own one. */
const LOCAL_NAME = /^[^.]+$|\.(localhost|local|localdomain|lan|internal|home|home\.arpa)$/;

/** The host this install doesn't answer to, or null when it does. */
export function unknownHost(
  req: Pick<OriginRequest, "forwardedHost" | "host" | "forwardedHeadersTrusted">, policy: OriginPolicy,
): string | null {
  const host = requestHost(req);
  if (!policy.hosts || !host) return null;
  let name: string;
  try {
    name = new URL(`http://${host}`).hostname.replace(/\.$/, "");
  } catch {
    return host;
  }
  return normalizeIp(name) || LOCAL_NAME.test(name) || policy.hosts.has(name) ? null : host;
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
  const stranger = unknownHost(req, policy);
  if (stranger) return `unknown host ${JSON.stringify(stranger)}`;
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
