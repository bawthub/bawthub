/**
 * Whether bots may use this computer (TASK-4073).
 *
 * GET /api/computer-access  → {allowed, canManage}
 * PUT /api/computer-access  {allowed} → the same
 *
 * Only a signed-in admin may change it; a bot can ask in chat, never press it.
 */

import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import { ComputerAccessUnavailable, computerAccessClient, type ComputerAccessClient } from "../lib/auth/computerAccess";
import type { LlmServiceReply } from "../lib/auth/llmServiceClient";
import { guardedUser } from "../lib/identity/requestUser";
import { mayUse } from "../middleware/routeGuard";
import { isRecord, noStore, readJsonBody, refuse } from "../lib/systemRoutes";
import { parseComputerAccess } from "@/lib/computerAccess";

const PATH = "/api/computer-access";

async function answer(c: Context<AppEnv>, run: () => Promise<LlmServiceReply>): Promise<Response> {
  try {
    const reply = await run();
    const access = reply.status === 200 ? parseComputerAccess(reply.body) : null;
    if (!access) throw new ComputerAccessUnavailable("computer_access_bad_response", `HTTP ${reply.status}`);
    noStore(c);
    return c.json({ ...access, canManage: mayUse(c, "PUT", PATH) });
  } catch (err) {
    if (!(err instanceof ComputerAccessUnavailable)) throw err;
    console.error(`[computer-access] ${c.req.method}: ${err.code}: ${err.message}`);
    return refuse(c, 503, err.code, "Couldn’t reach the setting. Try again in a moment.");
  }
}

export function createComputerAccessRoutes(client: ComputerAccessClient = computerAccessClient) {
  const routes = new Hono<AppEnv>();
  routes.get(PATH, (c) => answer(c, client.read));
  routes.put(PATH, async (c) => {
    const actor = guardedUser(c);
    const body = await readJsonBody(c);
    if (!isRecord(body) || typeof body.allowed !== "boolean" || Object.keys(body).length !== 1) {
      return refuse(c, 400, "invalid_request", "Send {allowed: true} or {allowed: false}");
    }
    const { allowed } = body;
    return answer(c, () => client.set(allowed, actor));
  });
  return routes;
}

export const computerAccessRoutes = createComputerAccessRoutes();
