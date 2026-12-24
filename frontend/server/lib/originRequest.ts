/** One socket-peer trust decision shared by HTTP, upgrade and route-local checks. */
import type { Context } from "hono";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { isTrustedProxy, normalizeIp } from "./auth/clientIp";
import { requestHost, shouldRefuse, type OriginPolicy } from "./originGuard";

export function createProxyTrustReader(settings: () => Promise<{ trustedProxies: string[] }>) {
  return async (peer: string | null | undefined): Promise<boolean> => {
    if (!normalizeIp(peer)) return false;
    try {
      return isTrustedProxy(peer, (await settings()).trustedProxies);
    } catch {
      // An outage cannot grant trust. The ordinary Host still works.
      return false;
    }
  };
}

export function contextRequestHost(c: Context): string | null {
  return requestHost({
    host: c.req.header("host") ?? new URL(c.req.url).host,
    forwardedHost: c.req.header("x-forwarded-host"),
    forwardedHeadersTrusted: c.get("trustedForwardedHeaders") === true,
  });
}

export function createOriginUpgradeHandler(
  policy: OriginPolicy,
  trust: (peer: string | null | undefined) => Promise<boolean>,
  next: (request: IncomingMessage, socket: Duplex, head: Buffer) => void,
) {
  return async (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Node removes its own listener before "upgrade", so without this one a
    // dropped connection ends the process (TASK-3967). Never taken off.
    socket.on("error", () => {});
    socket.pause();
    try {
      const header = (name: string) => {
        const value = request.headers[name];
        return Array.isArray(value) ? value[0] : value;
      };
      const trusted = header("x-forwarded-host") ? await trust(request.socket.remoteAddress) : false;
      if (socket.destroyed) return;
      const refused = shouldRefuse({
        method: "GET",
        origin: header("origin"),
        forwardedHost: header("x-forwarded-host"),
        forwardedHeadersTrusted: trusted,
        host: header("host"),
        secFetchSite: header("sec-fetch-site"),
      }, policy);
      if (refused) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      next(request, socket, head);
    } catch {
      socket.destroy();
    } finally {
      if (!socket.destroyed) socket.resume();
    }
  };
}
