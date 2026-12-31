/**
 * Whether bots may use this computer (TASK-4073).
 *
 * GET  /api/computer-access                  → {allowed, decided, requests, canManage, host}
 * PUT  /api/computer-access {allowed}        → the same, without host
 * POST /api/computer-access/dismiss {turnId} → the same, and {dismissed}: whether a request was put off
 *
 * Only a signed-in admin may change it; a bot can ask in chat, never press it.
 * Anyone signed in can say "Not now" to what a bot asked them.
 */

import { release } from "node:os";
import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import { ComputerAccessUnavailable, computerAccessClient, type ComputerAccessClient } from "../lib/auth/computerAccess";
import type { LlmServiceReply } from "../lib/auth/llmServiceClient";
import { guardedUser } from "../lib/identity/requestUser";
import { mayUse } from "../middleware/routeGuard";
import { isRecord, noStore, readJsonBody, refuse } from "../lib/systemRoutes";
import { parseComputerAccess, type ComputerHost } from "@/lib/computerAccess";

const PATH = "/api/computer-access";

/** Containers on Windows run on WSL's kernel, which says so. Used when llm-bawt can't name the computer. */
const kernelHost: ComputerHost | null = /microsoft/i.test(release()) ? { system: "windows", computer: null, account: null } : null;

async function answer(c: Context<AppEnv>, run: () => Promise<LlmServiceReply>, host?: ComputerHost | null): Promise<Response> {
  try {
    const reply = await run();
    const access = reply.status === 200 ? parseComputerAccess(reply.body) : null;
    if (!access) throw new ComputerAccessUnavailable("computer_access_bad_response", `HTTP ${reply.status}`);
    noStore(c);
    const dismissed = isRecord(reply.body) && typeof reply.body.dismissed === "boolean" ? { dismissed: reply.body.dismissed } : {};
    return c.json({ ...(host && { host }), ...access, ...dismissed, canManage: mayUse(c, "PUT", PATH) });
  } catch (err) {
    if (!(err instanceof ComputerAccessUnavailable)) throw err;
    console.error(`[computer-access] ${c.req.method}: ${err.code}: ${err.message}`);
    return refuse(c, 503, err.code, "Couldn’t reach the setting. Try again in a moment.");
  }
}

export function createComputerAccessRoutes(client: ComputerAccessClient = computerAccessClient, fallback = kernelHost) {
  const routes = new Hono<AppEnv>();
  routes.get(PATH, (c) => answer(c, client.read, fallback));
  routes.put(PATH, async (c) => {
    const actor = guardedUser(c);
    const body = await readJsonBody(c);
    if (!isRecord(body) || typeof body.allowed !== "boolean" || Object.keys(body).length !== 1) {
      return refuse(c, 400, "invalid_request", "Send {allowed: true} or {allowed: false}");
    }
    const { allowed } = body;
    return answer(c, () => client.set(allowed, actor));
  });
  routes.post(`${PATH}/dismiss`, async (c) => {
    const actor = guardedUser(c);
    const body = await readJsonBody(c);
    const turnId = isRecord(body) && Object.keys(body).length === 1 && typeof body.turnId === "string" ? body.turnId.trim() : "";
    if (!turnId) return refuse(c, 400, "invalid_request", "Send {turnId}");
    return answer(c, () => client.dismiss(turnId, actor));
  });
  return routes;
}

export const computerAccessRoutes = createComputerAccessRoutes();
