/**
 * Health check endpoint.
 *
 * GET /api/health — tests DB connection and returns server status.
 */

import { Hono } from "hono";
import { pingDatabase } from "../lib/systemHealth";
import { releaseInfo } from "../lib/releaseInfo";

export const healthRoutes = new Hono();

healthRoutes.get("/health", async (c) => {
  let dbLatencyMs: number | null = null;
  try {
    dbLatencyMs = await pingDatabase();
  } catch (error) {
    console.error("[health] DB check failed:", error);
  }
  const connected = dbLatencyMs !== null;

  return c.json(
    {
      status: connected ? "healthy" : "degraded",
      db: {
        status: connected ? "connected" : "error",
        latencyMs: dbLatencyMs,
      },
      // Baked image identity; null on dev/HMR. Local builds omit workflow fields.
      release: releaseInfo(),
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    },
    connected ? 200 : 503,
  );
});
