/** Optional passwordless LAN sign-in. Network, authority and edge checks all apply. */
import { isIP } from "node:net";
import { normalizeIp, proxyList } from "./clientIp";

export interface HomeNetworkSettings {
  enabled: boolean;
  cidrs: string[];
  excludedUserIds: string[];
  allowedHosts: string[];
}

export const HOME_SESSION_AGENT = "home-network-sign-in";
export const HOME_SESSION_TTL_S = 60 * 60;
export const HOME_NETWORK_OFF: HomeNetworkSettings = {
  enabled: false, cidrs: [], excludedUserIds: [], allowedHosts: [],
};

function strings(value: unknown, limit = 64): string[] {
  if (!Array.isArray(value) || value.length > limit
    || value.some((s) => typeof s !== "string" || !s.length || s.length > 256)) {
    throw new Error("Invalid home-network configuration");
  }
  return [...new Set(value as string[])];
}

/** Exact authorities only, never URLs, wildcards, userinfo or forwarded hosts. */
export function homeAuthority(value: string | null): string | null {
  if (!value || /[\s/@\\?#*,]/.test(value)) return null;
  try {
    const url = new URL(`https://${value}`);
    if (!url.hostname || url.hostname.endsWith(".") || url.username || url.password) return null;
    return url.host.toLowerCase();
  } catch { return null; }
}

export function parseHomeNetwork(value: unknown): HomeNetworkSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid home-network configuration");
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some((key) => !["enabled", "cidrs", "excludedUserIds", "allowedHosts"].includes(key))
    || typeof row.enabled !== "boolean") throw new Error("Invalid home-network configuration");
  const cidrs = strings(row.cidrs);
  for (const entry of cidrs) {
    const [address, prefix, ...extra] = entry.split("/");
    // Mapped CIDRs have ambiguous family/prefix semantics; use ordinary IPv4.
    const family = isIP(address);
    if (!family || /::ffff:/i.test(address) || extra.length || !prefix || !/^\d+$/.test(prefix)
      || Number(prefix) < (family === 4 ? 8 : 32) || Number(prefix) > (family === 4 ? 32 : 128)) {
      throw new Error("Invalid or overly broad home-network CIDR");
    }
  }
  const hosts = strings(row.allowedHosts ?? []);
  const allowedHosts = hosts.map((host) => {
    const normalized = homeAuthority(host);
    if (!normalized) throw new Error("Invalid home-network host");
    return normalized;
  });
  return {
    enabled: row.enabled, cidrs, allowedHosts: [...new Set(allowedHosts)],
    excludedUserIds: strings(row.excludedUserIds),
  };
}

/** Bad optional stored data disables this method, never normal local recovery. */
export function storedHomeNetwork(value: unknown): HomeNetworkSettings {
  try { return parseHomeNetwork(value); } catch { return HOME_NETWORK_OFF; }
}

const EDGE_HEADERS = [
  "cf-connecting-ip", "cf-ray", "cdn-loop",
  "remote-user", "remote-groups", "remote-name", "remote-email",
];

export function homeRequestAllowed(
  request: Request, clientIp: string | null, baseURL: string, settings: HomeNetworkSettings,
): boolean {
  if (!settings.enabled || !settings.allowedHosts.length
    || EDGE_HEADERS.some((header) => request.headers.has(header))) return false;
  const host = homeAuthority(request.headers.get("host"));
  let expected: string | null;
  try { expected = homeAuthority(new URL(baseURL).host); } catch { return false; }
  // URL is generated from the incoming authority by the HTTP server. Neither
  // authority may be replaced by a caller's X-Forwarded-Host.
  const requestHost = homeAuthority(new URL(request.url).host);
  if (!host || host !== expected || host !== requestHost || !settings.allowedHosts.includes(host)) return false;
  const ip = normalizeIp(clientIp);
  return ip !== null && proxyList(settings.cidrs).list.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

export interface HomeUser {
  id: string;
  name: string;
  entityId: string;
  role: string | null;
  banned: boolean | null;
  banExpires: Date | null;
}

export function homeUserAllowed(user: HomeUser | null, settings: HomeNetworkSettings, now = Date.now()): user is HomeUser {
  if (!user || !user.entityId || user.entityId === "browser-check" || user.role?.split(",").some((role) => role.trim() === "admin")
    || settings.excludedUserIds.includes(user.id)) return false;
  return !user.banned || (user.banExpires !== null && user.banExpires.valueOf() <= now);
}
