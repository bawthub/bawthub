/**
 * Generic llm-bawt proxy middleware.
 *
 * Replaces ~80 individual Next.js API route files with a single catch-all
 * that rewrites URLs and forwards requests to the llm-bawt backend.
 *
 * URL mapping:
 *   llmTarget() in lib/auth/routeRules.ts, which also says who may use each route
 *
 * Handles:
 *   - All HTTP methods (GET, POST, PUT, PATCH, DELETE)
 *   - Query param forwarding
 *   - Request body forwarding (JSON + multipart)
 *   - SSE streaming (chunked transfer)
 *   - Prompt body escaping for /v1/prompts/* write paths
 */

import { Hono } from "hono";
import type { Context } from "hono";
import { llmFetch, llmUnavailable, type LlmFetchInit } from "../lib/llmFetch";
import { resolveLlmUrl } from "../lib/llmUrl";
import { requestUser, requestUserIsAdmin, requestUserVia } from "../lib/identity/requestUser";
import { bindPromptScheduleOwner } from "./promptScheduleOwner";
import { proxyIntegration } from "./integrationProxy";
import { bindUpstreamUser } from "./upstreamUserBinding";
import { boundDecisionBody, operatorAuthorization } from "../lib/auth/operatorBearer";
import { backendPath, llmTarget, ruleFor } from "../lib/auth/routeRules";
import { mimeEssence, passthroughSafetyHeaders } from "../lib/contentSecurity";

// ── Prompt body escaping (ported from chat/proxy/[...path]) ──────────

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function escapePromptBody(body: string, requiredVars: string[] = []): string {
  const allowed = new Set(requiredVars);
  return body.replace(/\{([^{}]*)\}/g, (match, inner: string) => {
    const trimmed = inner.trim();
    if (allowed.has(trimmed) && IDENTIFIER_RE.test(trimmed)) {
      return match;
    }
    return `{{${inner}}}`;
  });
}

function unescapePromptBody(body: string): string {
  return body.replace(/\{\{([^{}]*)\}\}/g, "{$1}");
}

function isPromptWritePath(targetPath: string): boolean {
  return /^\/v1\/prompts\/[^/]+(\/validate|\/preview)?$/.test(targetPath);
}

function isPromptReadPath(targetPath: string): boolean {
  return targetPath.startsWith("/v1/prompts");
}

function unescapeBodies(obj: unknown): unknown {
  if (typeof obj === "string") return obj;
  if (Array.isArray(obj)) return obj.map(unescapeBodies);
  if (obj && typeof obj === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      out[k] =
        k === "body" && typeof v === "string"
          ? unescapePromptBody(v)
          : unescapeBodies(v);
    }
    return out;
  }
  return obj;
}

// ── Query-param normalisation ────────────────────────────────────────
// The Next.js API routes translated client-side camelCase params to the
// snake_case the llm-bawt backend expects.  The generic proxy must do
// the same so the backend actually sees them.

const PARAM_RENAMES: Record<string, string> = {
  botId: "bot_id",
  userId: "user_id",
  messageId: "message_id",
  turnId: "turn_id",
  botIds: "bot_ids",
  taskId: "task_id",
  jobType: "job_type",
  includeResolved: "include_resolved",
};

function normaliseParams(incoming: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams();
  incoming.forEach((value, key) => {
    const mapped = PARAM_RENAMES[key];
    if (mapped && !incoming.has(mapped)) {
      // Rename camelCase → snake_case (only if snake_case wasn't already sent)
      out.append(mapped, value);
    } else {
      out.append(key, value);
    }
  });
  return out;
}

// ── Proxy handler ────────────────────────────────────────────────────

async function proxyToLlmBawt(c: Context): Promise<Response> {
  const llmUrl = await resolveLlmUrl();
  const method = c.req.method;
  const path = c.req.path;

  const targetPath = llmTarget(path);
  if (!targetPath) {
    return c.json({ error: "No proxy mapping for path" }, 404);
  }

  // Build target URL with normalised query params
  const incomingUrl = new URL(c.req.url);
  const normalisedParams = normaliseParams(incomingUrl.searchParams);
  // Prompt templates can contain format escapes that the shared UI must render
  // itself. Opt out of the ordinary editor-friendly read unescaping for this GET.
  const rawPromptTemplate = method === "GET" && isPromptReadPath(targetPath)
    && normalisedParams.get("raw_template") === "true";
  normalisedParams.delete("raw_template");
  const targetUrl = new URL(`${llmUrl}${targetPath}`);
  // This broker is bridge-only: never return its bearer through a browser
  // proxy alias. Check the URL after normalization and percent-decoding, too.
  const backend = backendPath(targetPath);
  if (backend === null) return c.json({ error: "Invalid proxy path" }, 400);
  if (backend === "/v1/providers/chatgpt-app/token") {
    return c.json({ error: "Not found" }, 404);
  }
  normalisedParams.forEach((value, key) => {
    targetUrl.searchParams.append(key, value);
  });

  const isSSE =
    targetPath === "/v1/ws" ||
    c.req.header("accept")?.includes("text/event-stream");
  const isTurnResponse = /^\/v1\/turn-logs\/[^/]+\/response\/?$/.test(targetUrl.pathname);
  if (isTurnResponse) c.header("Cache-Control", "no-store");

  // Build headers
  const headers: Record<string, string> = {};
  if (method !== "GET") {
    headers["Content-Type"] = c.req.header("content-type") || "application/json";
  } else if (isSSE) {
    headers["Accept"] = "text/event-stream";
  }
  // Seekable media (TASK-1115): pass the browser's range and validators so
  // upstream can answer 206/304/416 instead of always sending the full body.
  if (method === "GET" || method === "HEAD") {
    for (const name of ["range", "if-range", "if-none-match"]) {
      const value = c.req.header(name);
      if (value) headers[name] = value;
    }
  }

  // Build fetch options
  const options: RequestInit = { method, headers };
  if (isTurnResponse) options.cache = "no-store";

  // Forward request body for non-GET methods
  if (method !== "GET" && method !== "HEAD") {
    const rawBody = await c.req.text();
    if (rawBody && rawBody.trim() !== "") {
      // Prompt body escaping for write paths
      if (isPromptWritePath(targetPath)) {
        try {
          const parsed = JSON.parse(rawBody);
          if (parsed && typeof parsed.body === "string") {
            const vars: string[] = parsed.required_vars || [];
            parsed.body = escapePromptBody(parsed.body, vars);
            options.body = JSON.stringify(parsed);
          } else {
            options.body = rawBody;
          }
        } catch {
          options.body = rawBody;
        }
      } else {
        options.body = rawBody;
      }
    }
  }

  // Act as the request's user on every upstream route (TASK-1337). Runs on the
  // client's original carriers, before the integration branch and before the
  // schedule-owner rewrite, so neither can launder a client-chosen user.
  const userError = await bindUpstreamUser(c, targetUrl, options);
  if (userError) return userError;
  // Tell llm-bawt whose window this is (its web_user()): it returns an open
  // private conversation to no one else. Only a signed-in person counts: a
  // picked profile proves nothing, and a bot is not the person it acts for.
  const user = requestUser(c);
  const via = requestUserVia(c);
  if (user && (via === "session" || via === "proxy")) {
    headers["X-BawtHub-User"] = user;
    // An admin may read everyone's records; llm-bawt keeps anyone else to their own (TASK-4204).
    if (requestUserIsAdmin(c)) headers["X-BawtHub-Admin"] = "1";
  }

  // llm-bawt's operator writes need the service bearer (TASK-2370). The route
  // guard has already checked that this person may use the route.
  let authorization: string | undefined;
  if (ruleFor(method, path)?.bearer) {
    const granted = operatorAuthorization(c);
    if (granted instanceof Response) return granted;
    authorization = granted;
    const bound = boundDecisionBody(c, method, backend, typeof options.body === "string" ? options.body : undefined);
    if (bound !== null) options.body = bound;
  }

  if (backend === "/v1/integrations" || backend.startsWith("/v1/integrations/")) {
    return proxyIntegration(c, targetUrl, typeof options.body === "string" ? options.body : undefined, authorization);
  }
  if (authorization) {
    options.headers = { ...(options.headers as Record<string, string>), Authorization: authorization };
  }

  const ownerError = bindPromptScheduleOwner(c, targetUrl, options);
  if (ownerError) return ownerError;

  // SSE: forward abort signal and disable caching
  if (isSSE) {
    options.cache = "no-store";
    options.signal = c.req.raw.signal;
  }

  try {
    // No limit here: this route also carries streams, media and slow model
    // work. A read still ends when the browser leaves.
    const response = await llmFetch(c, targetUrl.toString(), { ...(options as LlmFetchInit), timeoutMs: null });
    const contentType =
      response.headers.get("content-type") || "application/json";

    // SSE streaming — pipe through directly
    if (contentType.includes("text/event-stream") && response.body) {
      return new Response(response.body, {
        status: response.status,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
          ...passthroughSafetyHeaders(contentType),
        },
      });
    }

    // Stream non-JSON files untouched, including text with non-UTF-8 bytes.
    // Match the MIME essence, not a substring in arbitrary parameters.
    const mime = mimeEssence(contentType);
    const isJson = mime === "application/json" || /^application\/[a-z0-9.+-]+\+json$/.test(mime);
    // HEAD, 204 and 304 carry no body; a JSON re-encode would add one.
    const bodiless = method === "HEAD" || response.status === 204 || response.status === 304;
    if (!isJson || bodiless) {
      const headers = new Headers(passthroughSafetyHeaders(contentType));
      headers.set("Content-Type", contentType);
      for (const name of ["cache-control", "etag", "content-length", "content-disposition", "last-modified",
        "expires", "content-range", "accept-ranges"]) {
        const value = response.headers.get(name);
        if (value) headers.set(name, value);
      }
      if (isTurnResponse) headers.set("cache-control", "no-store");
      return new Response(bodiless ? null : response.body, { status: response.status, headers });
    }

    // JSON response — unescape prompt bodies on read paths
    const responseText = await response.text();

    if (isPromptReadPath(targetPath) && !rawPromptTemplate && contentType.includes("json")) {
      try {
        const parsed = JSON.parse(responseText);
        const cleaned = unescapeBodies(parsed);
        return new Response(JSON.stringify(cleaned), {
          status: response.status,
          headers: { "Content-Type": contentType, "X-Content-Type-Options": "nosniff" },
        });
      } catch {
        // not valid JSON — fall through
      }
    }

    // TASK-847: textual *files* (txt/csv/json/md served from /v1/uploads)
    // still need their download/caching headers — keep the same passthrough
    // set the binary branch uses.
    const textHeaders: Record<string, string> = { "Content-Type": contentType, "X-Content-Type-Options": "nosniff" };
    for (const h of ["cache-control", "etag", "content-disposition", "last-modified", "expires"]) {
      const v = response.headers.get(h);
      if (v) textHeaders[h] = v;
    }
    if (isTurnResponse) textHeaders["cache-control"] = "no-store";
    return new Response(responseText, {
      status: response.status,
      headers: textHeaders,
    });
  } catch (err) {
    return llmUnavailable(c, err);
  }
}

// ── LLM profiles PATCH — path rewriting for entity_type ─────────────
// Next.js route: PATCH /api/llm/profiles/:entityId?entity_type=user
//   → PATCH /v1/profiles/user/:entityId (inserts entity_type into path)
// The generic proxy would send /v1/profiles/:entityId which is wrong.

async function llmProfilePatch(c: Context): Promise<Response> {
  const llmUrl = await resolveLlmUrl();
  const entityId = c.req.param("entityId") || "";
  const entityType = c.req.query("entity_type") || "user";

  const targetUrl = new URL(
    `${llmUrl}/v1/profiles/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
  );
  // Forward remaining query params (minus entity_type)
  const incomingUrl = new URL(c.req.url);
  incomingUrl.searchParams.forEach((value, key) => {
    if (key !== "entity_type") targetUrl.searchParams.append(key, value);
  });

  const body = await c.req.text();
  const options: RequestInit = {
    method: "PATCH",
    headers: { "Content-Type": c.req.header("content-type") || "application/json" },
    body: body || undefined,
  };
  // Same user binding and self-service guard as the generic proxy (TASK-2209).
  const userError = await bindUpstreamUser(c, targetUrl, options);
  if (userError) return userError;

  try {
    const response = await llmFetch(c, targetUrl.toString(), options as LlmFetchInit);
    const responseText = await response.text();
    return new Response(responseText, {
      status: response.status,
      headers: { "Content-Type": response.headers.get("content-type") || "application/json" },
    });
  } catch (err) {
    return llmUnavailable(c, err);
  }
}

// ── Export as Hono app ───────────────────────────────────────────────

export const proxyRoutes = new Hono();

// Specific overrides BEFORE catch-alls
proxyRoutes.patch("/api/llm/profiles/:entityId", llmProfilePatch);

// Handle all methods for all proxy patterns
proxyRoutes.all("/api/chat/proxy/*", proxyToLlmBawt);
proxyRoutes.all("/api/llm/*", proxyToLlmBawt);
proxyRoutes.all("/api/media/*", proxyToLlmBawt);
// /api/chat/* is the broadest — must come last so dedicated routes
// (registered before this middleware) match first.
proxyRoutes.all("/api/chat/*", proxyToLlmBawt);
