// TASK-1697: degrade loudly on a stale Prisma client instead of crash-looping.
//
// 10-29 00:52Z: a schema push without `pnpm db:generate` made the startup drift
// guard throw; the Hono server crash-looped and the dev API returned a silent
// 502 for 10+ minutes while the container stayed "healthy" (Vite still served).
// Now the server stays up: every /api/* answers 503 with the drift message, and
// the DB-free liveness route the container healthcheck probes fails too.
import { Hono, type MiddlewareHandler } from "hono";

export const LIVE_PATH = "/api/health/live";

/** Every /api/* is 503 with the drift message while the client is stale. */
export function driftGate(drift: string | null): MiddlewareHandler {
  if (drift) console.error(`[startup] PRISMA CLIENT DRIFT, serving 503 on /api/*: ${drift}`);
  return async (c, next) => {
    if (!drift) return next();
    return c.json({ status: "unavailable", error: drift }, 503);
  };
}

/** DB-free liveness: the process is up and the Prisma client matches the schema. */
export function liveRoutes(drift: string | null) {
  const routes = new Hono();
  routes.get(LIVE_PATH, (c) =>
    drift ? c.json({ status: "unavailable", error: drift }, 503) : c.json({ status: "ok" }),
  );
  return routes;
}
