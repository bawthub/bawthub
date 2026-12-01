/**
 * Which network sources may use the selected-subject policy (TASK-1653).
 *
 * `selected-subject` trusts the client to say who it is, which is only safe
 * on a private network. If a proxy mistake ever exposes such a deployment to
 * the Internet, anyone could name a user. So a picked subject is honored only
 * when every address on the request's path is private: the socket peer, every
 * X-Forwarded-For hop and X-Real-IP.
 *
 * Checking every hop needs no trusted-proxy configuration and can't be
 * spoofed open: a client can add private entries to X-Forwarded-For, but a
 * proxy in front appends the real (public) client address, and that one fails.
 * A client spoofing a public entry only refuses itself.
 *
 * Limit: the gate sees only what the path reports. Every proxy in front must
 * append (or overwrite with) its real client address. The dev Vite proxy
 * does (`xfwd`), and so do NPM and Traefik. A proxy that forwards a public
 * client with no client address, or passes a forged one through unchanged,
 * makes that client look private. No IP check can detect that, so this is
 * defense in depth behind the network restriction, not a replacement for it.
 *
 * Private by default: loopback, RFC 1918, IPv6 unique-local (fc00::/7).
 * Operators add ranges (e.g. a CGNAT VPN pool) with
 *   BAWTHUB_SUBJECT_SOURCE_ALLOW=100.64.0.0/10,203.0.113.7
 * An invalid entry is a startup error, never silently skipped.
 */

import type { BlockList } from "node:net";
import { isIP } from "node:net";
import type { Context } from "hono";
import { normalizeIp, proxyList, socketPeer } from "../auth/clientIp";

/** Generic private ranges (not any install's network). */
export const PRIVATE_SOURCE_RANGES = [
  "127.0.0.0/8",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "::1/128",
  "fc00::/7",
] as const;

export function subjectSourceAllowList(env: NodeJS.ProcessEnv = process.env): BlockList {
  const extra = (env.BAWTHUB_SUBJECT_SOURCE_ALLOW ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  const { list, invalid } = proxyList([...PRIVATE_SOURCE_RANGES, ...extra]);
  if (invalid.length) {
    throw new Error(`BAWTHUB_SUBJECT_SOURCE_ALLOW has invalid entries: ${JSON.stringify(invalid)}`);
  }
  return list;
}

/** Every address on the request's path; null where one is missing or malformed. */
export function requestSourceChain(peer: string | null, forwardedFor: string | undefined, realIp: string | undefined): (string | null)[] {
  const chain: (string | null)[] = [normalizeIp(peer)];
  for (const hop of (forwardedFor ?? "").split(",").map((h) => h.trim()).filter(Boolean)) chain.push(normalizeIp(hop));
  if (realIp?.trim()) chain.push(normalizeIp(realIp));
  return chain;
}

/** True only when every address is known and allowed. */
export function sourceChainAllowed(chain: readonly (string | null)[], allow: BlockList): boolean {
  return chain.length > 0 && chain.every((ip) => !!ip && allow.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4"));
}

/** The request's source chain, read from the socket and forwarding headers. */
export function sourceChainOf(c: Context): (string | null)[] {
  return requestSourceChain(socketPeer(c), c.req.header("x-forwarded-for"), c.req.header("x-real-ip"));
}
