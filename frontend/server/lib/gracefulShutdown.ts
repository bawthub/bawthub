/**
 * Stopping for a deploy: take no new connections, end event streams so
 * browsers reconnect at once, give requests in progress a few seconds, exit.
 * A live call can't be moved to the new process, so it ends with this one;
 * the updaters check the live-call count first.
 */
import type { IncomingMessage, Server, ServerResponse } from "node:http";

/** Under the 5 s `tsx watch` allows on dev, and the 10 s Docker allows, before killing. */
export const SHUTDOWN_GRACE_MS = 4_500;

/** A stream that only watches: ending it loses nothing. A reply being sent (POST) gets the grace period. */
function watchesEvents(req: IncomingMessage): boolean {
  return req.method === "GET" && !!req.headers.accept?.includes("text/event-stream");
}

/** Returns the stop function; calling it again does nothing. */
export function gracefulShutdown(
  servers: Server[], exit: () => void, graceMs = SHUTDOWN_GRACE_MS,
): () => void {
  const open = new Map<ServerResponse, IncomingMessage>();
  let stopping = false;
  let exited = false;
  const finish = () => {
    if (exited) return;
    exited = true;
    exit();
  };
  for (const server of servers) {
    server.prependListener("request", (req: IncomingMessage, res: ServerResponse) => {
      open.set(res, req);
      if (stopping) res.setHeader("Connection", "close");
      res.once("close", () => {
        open.delete(res);
        if (stopping && open.size === 0) finish();
      });
    });
  }
  return () => {
    if (stopping) return;
    stopping = true;
    for (const server of servers) server.close();
    for (const [res, req] of open) if (res.headersSent && watchesEvents(req)) res.end();
    if (open.size === 0) return finish();
    setTimeout(finish, graceMs).unref();
  };
}
