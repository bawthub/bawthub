import { Hono } from "hono";
import { sessionsEnforced, type AuthDeployment } from "../lib/auth/deployment";
import {
  createInspectionAttestationVerifier, INSPECTION_MAC_HEADER, INSPECTION_MAX_BODY, readInspectionAttestationKey,
} from "../lib/auth/inspectionAttestation";
import type { observeInspectionTasks } from "../lib/auth/inspectionObservation";
import type { InspectionViewport } from "../lib/auth/inspectionRenderer";
import type { InspectionCaller } from "../lib/auth/inspectionSessions";
import { verifiedServiceCaller } from "../lib/identity/serviceCaller";

export const INSPECTION_TASKS_PATH = "/internal/inspection/tasks";

type Deps = {
  deployment: AuthDeployment;
  isInstalledBot: (botId: string) => Promise<boolean>;
  observe: (caller: InspectionCaller, viewport: InspectionViewport) => ReturnType<typeof observeInspectionTasks>;
  key?: () => Buffer | null;
};

async function readBody(body: ReadableStream<Uint8Array> | null): Promise<Uint8Array | null> {
  if (!body) return null;
  const reader = body.getReader();
  const buffer = new Uint8Array(INSPECTION_MAX_BODY);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return buffer.subarray(0, length);
      if (value.byteLength > buffer.byteLength - length) {
        void reader.cancel().catch(() => {});
        return null;
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

/** Internal listener only, behind required serviceAuth. No public proxy or browser session. */
export function createInspectionObservationRoutes({ deployment, isInstalledBot, observe, key = readInspectionAttestationKey }: Deps) {
  const routes = new Hono();
  if (!deployment.sessions || !sessionsEnforced(deployment)) return routes;
  const verify = createInspectionAttestationVerifier({ origin: deployment.baseURL, key });
  routes.post(INSPECTION_TASKS_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    if (verifiedServiceCaller(c)?.kind !== "service") return c.json({ status: "unauthorized" }, 401);
    if (c.req.header("Content-Type") !== "application/json" || c.req.header("Content-Encoding") !== undefined
      || new URL(c.req.url).search) return c.json({ status: "invalid_request" }, 400);
    try {
      const bytes = await readBody(c.req.raw.body);
      if (!bytes) return c.json({ status: "invalid_request" }, 400);
      const proof = verify(bytes, c.req.header(INSPECTION_MAC_HEADER));
      if (!proof) return c.json({ status: "unauthorized" }, 401);
      if (!await isInstalledBot(proof.caller.botId)) return c.json({ status: "authorization_required" }, 403);
      const result = await observe(proof.caller, proof.viewport);
      if (result.status !== "connected") return c.json({ status: result.status }, 403);
      c.header("Content-Type", "image/png");
      return c.body(Uint8Array.from(result.screenshot));
    } catch {
      // Do not disclose signed identities, renderer details, or DB errors.
      return c.json({ status: "unavailable" }, 503);
    }
  });
  return routes;
}
