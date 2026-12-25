/**
 * TASK-4022: any event stream under /api/ can also be read over a WebSocket.
 *
 * A browser opens about six connections per server on HTTP/1.1, shared by all
 * its tabs, and an event stream keeps one for as long as its tab is open.
 * WebSockets don't count towards that limit. The upgrade runs as an ordinary
 * GET through the whole app, so sign-in and user binding are the route's own,
 * and the stream's text is passed on unchanged (`src/lib/liveStream.ts` reads it).
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { Hono } from "hono";
import { WebSocketServer, type WebSocket } from "ws";
import type { AppEnv } from "./env";

/** A raw upgrade as a Hono request. Throws on malformed headers or Host. */
export function upgradeRequest(request: IncomingMessage, init: { accept?: string; signal?: AbortSignal } = {}): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
  }
  if (init.accept) headers.set("accept", init.accept);
  const url = new URL(request.url ?? "/", `http://${request.headers.host || "localhost"}`);
  return new Request(url, { method: request.method || "GET", headers, signal: init.signal });
}

export function refuseUpgrade(socket: Duplex, status: string): void {
  if (socket.writable) {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
  socket.destroy();
}

// The browser only listens, so anything large from it is not ours.
const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1024 });

/** Waits for each chunk to leave, so a slow reader holds the stream back as it would over HTTP. */
async function pipe(body: ReadableStream<Uint8Array>, ws: WebSocket, gone: AbortSignal): Promise<void> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  gone.addEventListener("abort", () => { reader.cancel().catch(() => {}); });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const text = decoder.decode(value, { stream: true });
    if (text) await new Promise<void>((sent, failed) => ws.send(text, (error) => (error ? failed(error) : sent())));
  }
}

export function createStreamUpgradeHandler(app: { fetch: Hono<AppEnv>["fetch"] }) {
  return async (request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> => {
    const gone = new AbortController();
    const leave = () => gone.abort();
    // "end" too: an upgraded socket stays half open when the caller hangs up.
    socket.once("end", leave);
    socket.once("close", leave);
    let body: ReadableStream<Uint8Array> | null = null;
    try {
      const response = await app.fetch(
        upgradeRequest(request, { accept: "text/event-stream", signal: gone.signal }),
        { incoming: request, outgoing: undefined },
      );
      body = response.body;
      if (gone.signal.aborted) {
        socket.destroy();
      } else if (!response.ok || !body || !response.headers.get("content-type")?.includes("text/event-stream")) {
        refuseUpgrade(socket, response.status >= 400 ? `${response.status} Refused` : "404 Not Found");
      } else {
        const stream = body;
        // An invalid handshake is answered by ws itself, which never calls back.
        sockets.handleUpgrade(request, socket, head, (ws) => {
          ws.on("error", leave);
          pipe(stream, ws, gone.signal).then(() => ws.close(), () => ws.terminate());
        });
        return;
      }
    } catch {
      if (gone.signal.aborted) socket.destroy();
      else refuseUpgrade(socket, "400 Bad Request");
    }
    gone.abort();
    await body?.cancel().catch(() => {});
  };
}
