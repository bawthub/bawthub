import httpProxy from "http-proxy";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

/**
 * TASK-4948: helper PCs dial in here and end in llm-bawt's ops service
 * (`ops/helper_link.py`), which checks each one's own key. Nothing here reads
 * or needs a sign-in, and a caller's sign-in is never passed on. Anyone can ask
 * for a pairing code, so the addresses a caller came through go along: the ops
 * service shares out the codes by them, and trusts none of them.
 */
const PATHS = new Set(["/api/helper-pcs/pair", "/api/helper-pcs/link", "/api/helper-pcs/stream"]);
const FORWARDED = new Set(["host", "connection", "upgrade", "authorization", "x-forwarded-for"]);

export const isHelperLink = (url: string | undefined): boolean => PATHS.has((url ?? "").split("?", 1)[0]);

export function createHelperLinkUpgrade(target = "http://ops-reconciler:8652") {
  const proxy = httpProxy.createProxyServer({ target, ws: true });
  // Answered or not, the PC tries again by itself.
  proxy.on("error", (_error, _request, client) => { if ("destroy" in client) client.destroy(); });
  // A PC gone before the ops service answers must not leave that connection open (TASK-3967).
  proxy.on("proxyReqWs", (outgoing, _request, socket) => {
    const abandon = () => outgoing.destroy();
    socket.once("close", abandon);
    outgoing.once("upgrade", () => socket.off("close", abandon));
  });
  return (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    for (const name of Object.keys(request.headers)) {
      if (!FORWARDED.has(name) && !name.startsWith("sec-websocket-")) delete request.headers[name];
    }
    request.headers["x-forwarded-for"] = [request.headers["x-forwarded-for"], request.socket.remoteAddress].filter(Boolean).join(", ");
    proxy.ws(request, socket, head);
  };
}
