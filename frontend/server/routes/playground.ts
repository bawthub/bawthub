/**
 * Playground proxy (TASK-2190): one-time-view artifacts bots send the user.
 *
 * llm-bawt owns the store (/v1/playground). This router binds every call to
 * the request's user and forwards only what the viewer needs. It exists apart
 * from the generic proxy because content needs Range (video seeking) and the
 * upstream safety headers (CSP sandbox, nosniff, no-store) passed through
 * untouched, which the generic passthrough drops.
 *
 *   GET  /api/playground                 list (metadata only) + senders; ?view=&q=
 *   GET  /api/playground/:id             one artifact's metadata
 *   POST /api/playground/:id/open        mark opened, mint the view token
 *   GET  /api/playground/:id/content     bytes/text, with ?token= (and ?version= for an earlier one)
 *   GET  /api/playground/:id/versions    earlier versions' metadata (TASK-3487)
 *   GET  /api/playground/:id/saved       what the page saved for itself (TASK-4926)
 *   POST /api/playground/:id/saved       {client, batches: [{seq, changes}]}: save some of its keys
 *   GET  /api/playground/:id/preview     card preview; never opens (TASK-2195)
 *   POST /api/playground/:id/close       no-op kept for old clients (TASK-2195)
 *   POST /api/playground/:id/state       {action}: read/unread/archive/unarchive/trash/restore
 *   POST /api/playground/:id/approve     {revision}: the user approved that version (TASK-3801)
 *   POST /api/playground/:id/delete      delete forever (only from Trash)
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../lib/env";
import { LLM_TIMEOUT_MS, llmFetch, logLlmFailure } from "../lib/llmFetch";
import { boundUser } from "../lib/identity/requestUser";
import { isAutomationSession } from "../lib/automationSession";
import { dismissLookAtArtifact } from "../lib/lookAtStore";
import { resolveActor } from "../lib/agentActivity";
import { approverOf, withCards } from "../lib/playgroundTasks";
import { mayUse } from "../middleware/routeGuard";

export const playgroundRoutes = new Hono<AppEnv>();

/** Upstream ids are `pg_` + Crockford base32; anything else never leaves here. */
export const ARTIFACT_ID_RE = /^pg_[0-9A-Za-z]{10,40}$/;
const BOT_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const CONTENT_HEADERS = [
  "content-type", "content-length", "content-range", "accept-ranges", "content-disposition",
  "content-security-policy", "x-content-type-options", "x-playground-kind",
] as const;

const VIEWS = new Set(["inbox", "archive", "trash", "all"]);
const ACTIONS = new Set(["read", "unread", "archive", "unarchive", "trash", "restore"]);

/** The backend keeps 1,000,000 characters a page, each up to six bytes as JSON. */
const savedLimit = bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => c.json({ detail: "too_big" }, 413) });

type Upstream = { path: string; method?: "GET" | "POST"; query?: Record<string, string>; body?: unknown };

async function upstream(c: Context<AppEnv>, user: string, { path, method = "GET", query = {}, body }: Upstream,
  headers: Record<string, string> = {}): Promise<Response> {
  return llmFetch(c, `/v1/playground${path}?${new URLSearchParams({ user, ...query })}`, {
    // A video plays for as long as it lasts; only the start is timed.
    method, startTimeoutMs: LLM_TIMEOUT_MS,
    headers: body === undefined ? headers : { ...headers, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Pass a JSON answer (or error) through with its status, never cached. */
async function json(response: Response, rewrite?: (body: Record<string, unknown>) => void | Promise<void>): Promise<Response> {
  const body = await response.json().catch(() => ({ detail: "bad_upstream" })) as Record<string, unknown>;
  if (response.ok && rewrite) await rewrite(body);
  return Response.json(body, { status: response.status, headers: { "Cache-Control": "no-store" } });
}

function unavailable(c: Context<AppEnv>, error: unknown): Response {
  if (error instanceof Error && error.name === "AbortError") return new Response(null, { status: 499 });
  logLlmFailure(c, error);
  return c.json({ detail: "backend_unavailable" }, 503);
}

function artifactId(c: Context<AppEnv>): string | Response {
  const id = c.req.param("id") ?? "";
  return ARTIFACT_ID_RE.test(id) ? id : c.json({ detail: "not_found" }, 404);
}

playgroundRoutes.get("/api/playground", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const query: Record<string, string> = {};
  const bot = c.req.query("bot");
  if (bot) {
    if (!BOT_RE.test(bot)) return c.json({ detail: "invalid_bot" }, 400);
    query.bot = bot;
  }
  const status = c.req.query("status");
  if (status) {
    if (status !== "unopened" && status !== "expired") return c.json({ detail: "invalid_status" }, 400);
    query.status = status;
  }
  const view = c.req.query("view");
  if (view) {
    if (!VIEWS.has(view)) return c.json({ detail: "invalid_view" }, 400);
    query.view = view;
  }
  if (c.req.query("selection") === "true") query.selection = "true";
  const q = c.req.query("q")?.trim();
  if (q) query.q = q.slice(0, 200);
  try {
    return await json(await upstream(c, user, { path: "", query }),
      (body) => Array.isArray(body.items) ? withCards(body.items) : undefined);
  } catch (error) {
    return unavailable(c, error);
  }
});

playgroundRoutes.post("/api/playground/batch", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const { view, action, ids } = (await c.req.json().catch(() => null)) ?? {};
  if (!["inbox", "archive", "trash"].includes(view) ||
      !(action === "delete" ? view === "trash" : ACTIONS.has(action)) ||
      !Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === "string" && ARTIFACT_ID_RE.test(id)) ||
      new Set(ids).size !== ids.length) return c.json({ detail: "invalid_selection" }, 400);
  try {
    return await json(await upstream(c, user, { path: "/batch", method: "POST", body: { view, action, ids } }));
  } catch (error) {
    return unavailable(c, error);
  }
});

playgroundRoutes.get("/api/playground/:id", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const id = artifactId(c);
  if (id instanceof Response) return id;
  try {
    return await json(await upstream(c, user, { path: `/${id}` }), async (body) => {
      // Asked before the bot is told anything (approveArtifact.ts).
      body.can_approve = mayUse(c, "POST", `/api/playground/${id}/approve`);
      await withCards([body]);
    });
  } catch (error) {
    return unavailable(c, error);
  }
});

playgroundRoutes.post("/api/playground/:id/open", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const id = artifactId(c);
  if (id instanceof Response) return id;
  try {
    const response = await upstream(c, user, { path: `/${id}/open`, method: "POST" });
    // The browser reads content through this proxy, never llm-bawt directly.
    return await json(response, async (body) => {
      if (body.artifact && typeof body.artifact === "object") await withCards([body.artifact as Record<string, unknown>]);
      const token = typeof body.token === "string" ? body.token : "";
      body.content_path = `/api/playground/${id}/content?token=${encodeURIComponent(token)}`;
    });
  } catch (error) {
    return unavailable(c, error);
  }
});

playgroundRoutes.get("/api/playground/:id/content", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const id = artifactId(c);
  if (id instanceof Response) return id;
  const token = c.req.query("token") ?? "";
  if (!token || token.length > 128) return c.json({ detail: "invalid_token" }, 403);
  const query: Record<string, string> = { token };
  const version = c.req.query("version");
  if (version !== undefined) {
    if (!/^[1-9]\d{0,5}$/.test(version)) return c.json({ detail: "invalid_version" }, 400);
    query.version = version;
  }
  const forward: Record<string, string> = {};
  const range = c.req.header("range");
  if (range) forward.Range = range;
  try {
    const response = await upstream(c, user, { path: `/${id}/content`, query }, forward);
    if (!response.ok && response.status !== 206) return await json(response);
    const headers = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    for (const name of CONTENT_HEADERS) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers });
  } catch (error) {
    return unavailable(c, error);
  }
});

/** TASK-3487: earlier versions' metadata (oldest first), for the viewer's history picker. */
playgroundRoutes.get("/api/playground/:id/versions", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const id = artifactId(c);
  if (id instanceof Response) return id;
  try {
    return await json(await upstream(c, user, { path: `/${id}/versions` }));
  } catch (error) {
    return unavailable(c, error);
  }
});

/** TASK-4926: a page's own data. The viewer calls these for the page, which has no sign-in. */
playgroundRoutes.get("/api/playground/:id/saved", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const id = artifactId(c);
  if (id instanceof Response) return id;
  try {
    return await json(await upstream(c, user, { path: `/${id}/saved` }));
  } catch (error) {
    return unavailable(c, error);
  }
});

function isSavedBatch(batch: unknown): boolean {
  const { seq, changes } = (batch ?? {}) as { seq?: unknown; changes?: unknown };
  return Number.isSafeInteger(seq) && !!changes && typeof changes === "object" && !Array.isArray(changes) &&
    Object.values(changes).every((value) => value === null || typeof value === "string");
}

playgroundRoutes.post("/api/playground/:id/saved", savedLimit, async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const id = artifactId(c);
  if (id instanceof Response) return id;
  const { client, batches } = (await c.req.json().catch(() => null)) ?? {};
  if (typeof client !== "string" || !Array.isArray(batches) || !batches.every(isSavedBatch)) {
    return c.json({ detail: "invalid_changes" }, 400);
  }
  try {
    return await json(await upstream(c, user, { path: `/${id}/saved`, method: "POST", body: { client, batches } }));
  } catch (error) {
    return unavailable(c, error);
  }
});

/** TASK-2195: the chat card's preview. Never opens; gone once the view starts. */
playgroundRoutes.get("/api/playground/:id/preview", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const id = artifactId(c);
  if (id instanceof Response) return id;
  try {
    const response = await upstream(c, user, { path: `/${id}/preview` });
    if (!response.ok) return await json(response);
    const headers = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    for (const name of CONTENT_HEADERS) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers });
  } catch (error) {
    return unavailable(c, error);
  }
});

playgroundRoutes.post("/api/playground/:id/close", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const id = artifactId(c);
  if (id instanceof Response) return id;
  try {
    return await json(await upstream(c, user, { path: `/${id}/close`, method: "POST" }));
  } catch (error) {
    return unavailable(c, error);
  }
});

playgroundRoutes.post("/api/playground/:id/state", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const id = artifactId(c);
  if (id instanceof Response) return id;
  const body = await c.req.json().catch(() => null) as { action?: unknown } | null;
  const action = typeof body?.action === "string" ? body.action : "";
  if (!ACTIONS.has(action)) return c.json({ detail: "invalid_action" }, 400);
  try {
    return await json(await upstream(c, user, { path: `/${id}/state`, method: "POST", body: { action } }));
  } catch (error) {
    return unavailable(c, error);
  }
});

playgroundRoutes.post("/api/playground/:id/approve", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const id = artifactId(c);
  if (id instanceof Response) return id;
  const revision = ((await c.req.json().catch(() => null)) as { revision?: unknown } | null)?.revision;
  if (!Number.isInteger(revision) || (revision as number) < 1) return c.json({ detail: "invalid_revision" }, 400);
  try {
    const response = await upstream(c, user, { path: `/${id}/approve`, method: "POST", body: { revision, approved_by: approverOf(resolveActor(c)) } });
    const latest = response.ok ? ((await response.clone().json().catch(() => null)) as { revision?: unknown } | null)?.revision : null;
    // An earlier version's approval leaves the newer one waiting. Best effort: the approval itself is already recorded.
    if (latest === revision && !isAutomationSession(c)) {
      await dismissLookAtArtifact(user, id).catch((error: unknown) =>
        console.error("[playground] look-at update failed:", error instanceof Error ? error.name : "unknown"));
    }
    return await json(response);
  } catch (error) {
    return unavailable(c, error);
  }
});

playgroundRoutes.post("/api/playground/:id/delete", async (c) => {
  const user = boundUser(c, c.req.query("user"));
  if (user instanceof Response) return user;
  const id = artifactId(c);
  if (id instanceof Response) return id;
  try {
    return await json(await upstream(c, user, { path: `/${id}/delete`, method: "POST" }));
  } catch (error) {
    return unavailable(c, error);
  }
});
