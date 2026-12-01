/**
 * The client IP, computed from the socket peer (TASK-1467 spike finding).
 *
 * Better Auth's own `getIP` reads headers only and believes a single-value
 * X-Forwarded-For, so any direct caller could choose its IP. Here the socket
 * peer is the starting point, and X-Forwarded-For is walked right to left
 * only while each hop is one of the owner's trusted proxies
 * (AuthSettings.trustedProxies). With no trusted proxies, the peer is the
 * client and XFF is ignored entirely.
 *
 * The result is handed to Better Auth in CLIENT_IP_HEADER on a fresh Headers
 * object, overwriting whatever the caller sent under that name.
 */

import { BlockList, isIP } from "node:net";
import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";

export const CLIENT_IP_HEADER = "x-bawthub-client-ip";

/** Canonical form: IPv4-mapped IPv6 becomes IPv4; invalid → null. */
export function normalizeIp(raw: string | null | undefined): string | null {
  let ip = (raw ?? "").trim();
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) ip = mapped[1];
  const family = isIP(ip);
  if (!family) return null;
  return family === 6 ? ip.toLowerCase() : ip;
}

/** A BlockList of trusted proxies; invalid entries are skipped and reported. */
export function proxyList(entries: readonly string[]): { list: BlockList; invalid: string[] } {
  const list = new BlockList();
  const invalid: string[] = [];
  for (const entry of entries) {
    const [addr, prefixRaw, ...rest] = entry.trim().split("/");
    const ip = normalizeIp(addr);
    const family = ip ? (isIP(ip) === 6 ? "ipv6" : "ipv4") : null;
    const max = family === "ipv6" ? 128 : 32;
    const prefix = prefixRaw === undefined ? max : Number(prefixRaw);
    if (!ip || !family || rest.length || !Number.isInteger(prefix) || prefix < 0 || prefix > max || (prefixRaw !== undefined && !/^\d+$/.test(prefixRaw))) {
      invalid.push(entry);
      continue;
    }
    list.addSubnet(ip, prefix, family);
  }
  return { list, invalid };
}

function contains(list: BlockList, ip: string): boolean {
  return list.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

/** Only the actual socket peer can vouch for forwarded request headers. */
export function isTrustedProxy(peer: string | null | undefined, entries: readonly string[]): boolean {
  const ip = normalizeIp(peer);
  return ip !== null && contains(proxyList(entries).list, ip);
}

/**
 * The client IP for a request whose socket peer is `peer`: walk XFF right to
 * left past trusted proxies. Null when the peer is unknown or a hop that must
 * be believed is malformed.
 */
export function resolveClientIp(peer: string | null | undefined, forwardedFor: string | null | undefined, trusted: BlockList): string | null {
  let current = normalizeIp(peer);
  if (!current) return null;
  const hops = (forwardedFor ?? "").split(",").map((hop) => hop.trim()).filter(Boolean);
  while (contains(trusted, current) && hops.length) {
    const next = normalizeIp(hops.pop());
    if (!next) return null;
    current = next;
  }
  return current;
}

/** The socket peer of a Node request, or null outside @hono/node-server (tests). */
export function socketPeer(c: Context): string | null {
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    return null;
  }
}

/** Copy of the request headers with CLIENT_IP_HEADER set to `ip` (removed when null). */
export function withClientIp(headers: Headers, ip: string | null): Headers {
  const out = new Headers(headers);
  out.delete(CLIENT_IP_HEADER);
  if (ip) out.set(CLIENT_IP_HEADER, ip);
  return out;
}

/** The request's raw Request with the computed client IP header, for Better Auth's handler. */
export function requestWithClientIp(request: Request, ip: string | null): Request {
  return new Request(request, { headers: withClientIp(request.headers, ip) });
}
