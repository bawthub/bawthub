/**
 * A page a bot handed to its user because it asks if they're human (TASK-4620).
 *
 * GET  /api/page-handoffs/:id/live           → its picture as it changes, as an event stream
 * POST /api/page-handoffs/:id/input {events} → what the user did on it
 * POST /api/page-handoffs/:id/end {state}    → "done" or "cancelled"
 *
 * Only a signed-in person, and only for a page their own bot handed over.
 */

import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import { pageHandoffClient, PageHandoffUnavailable, type PageHandoffClient } from "../lib/auth/pageHandoffs";
import type { LlmServiceReply } from "../lib/auth/llmServiceClient";
import { guardedUser } from "../lib/identity/requestUser";
import { isRecord, noStore, readJsonBody, refuse } from "../lib/systemRoutes";

const PATH = "/api/page-handoffs/:id";
const ID = /^[0-9a-f]{32}$/;
const NO_PAGE = "There is no such page.";

function unavailable(c: Context<AppEnv>, err: unknown): Response {
  if (!(err instanceof PageHandoffUnavailable)) throw err;
  if (!c.req.raw.signal.aborted) console.error(`[page-handoffs] ${c.req.method}: ${err.code}: ${err.message}`);
  return refuse(c, 503, err.code, "Couldn’t reach the page. Try again in a moment.");
}

function refused(c: Context<AppEnv>, status: number): Response {
  if (status === 404) return refuse(c, 404, "not_found", NO_PAGE);
  if (status === 410) return refuse(c, 410, "page_over", "This page is over.");
  if (status === 400 || status === 422) return refuse(c, 400, "invalid_request", "That can’t be sent to the page.");
  return unavailable(c, new PageHandoffUnavailable("page_handoff_bad_response", `HTTP ${status}`));
}

async function pass(c: Context<AppEnv>, id: string, run: () => Promise<LlmServiceReply>): Promise<Response> {
  if (!ID.test(id)) return refused(c, 404);
  try {
    const { status } = await run();
    if (status !== 200) return refused(c, status);
    noStore(c);
    return c.json({ ok: true });
  } catch (err) {
    return unavailable(c, err);
  }
}

export function createPageHandoffRoutes(client: PageHandoffClient = pageHandoffClient) {
  const routes = new Hono<AppEnv>();
  routes.get(`${PATH}/live`, async (c) => {
    if (!ID.test(c.req.param("id"))) return refused(c, 404);
    let live: Response;
    try {
      live = await client.live(c, c.req.param("id"), guardedUser(c));
    } catch (err) {
      return unavailable(c, err);
    }
    if (live.status !== 200) {
      await live.body?.cancel();
      return refused(c, live.status);
    }
    return new Response(live.body, {
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
    });
  });
  routes.post(`${PATH}/input`, async (c) => {
    const actor = guardedUser(c);
    const body = await readJsonBody(c);
    if (!isRecord(body) || !Array.isArray(body.events) || Object.keys(body).length !== 1) {
      return refuse(c, 400, "invalid_request", "Send {events}");
    }
    const { events } = body;
    const id = c.req.param("id");
    return pass(c, id, () => client.input(id, actor, events));
  });
  routes.post(`${PATH}/end`, async (c) => {
    const actor = guardedUser(c);
    const body = await readJsonBody(c);
    const state = isRecord(body) && Object.keys(body).length === 1 ? body.state : null;
    if (state !== "done" && state !== "cancelled") return refuse(c, 400, "invalid_request", 'Send {state: "done"} or {state: "cancelled"}');
    const id = c.req.param("id");
    return pass(c, id, () => client.end(id, actor, state));
  });
  return routes;
}

export const pageHandoffRoutes = createPageHandoffRoutes();
