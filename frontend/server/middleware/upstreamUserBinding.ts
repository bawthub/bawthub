/**
 * Proxy user binding (TASK-1337) — every request the generic proxy forwards
 * to llm-bawt acts as the request's user (`requestUser(c)`), never as a value
 * the client chose and never as llm-bawt's DEFAULT_USER.
 *
 * Driven by llm-bawt's schema (lib/identity/upstreamUserContract.ts):
 *   1. Check — every client-supplied user (query `user`/`user_id`/`userId`,
 *      top-level JSON body `user`/`user_id`/`userId`, path `{user_id}`) must
 *      equal the request's user, else 403 `user_mismatch`.
 *   2. Inject — fields the route declares and the client left out are set to
 *      the request's user. Undeclared fields are never added, so strict
 *      bodies stay byte-valid; a body that was only checked is forwarded
 *      untouched.
 *   3. Exempt — `/v1/profiles*`: profile admin addresses entity ids directly
 *      (writes are gated by userGuard's bootstrap rules).
 */

import type { Context } from "hono";
import { requestUser, userMismatch } from "../lib/identity/requestUser";
import {
  UpstreamContractUnavailable,
  upstreamContract,
  type RouteUserCarriers,
  type UpstreamContractSource,
} from "../lib/identity/upstreamUserContract";

const CLIENT_USER_KEYS = ["user", "user_id", "userId"] as const;
/**
 * Delivery writes name their author in the body (TASK-1437), and the author
 * decides whose chat the message lands in. A signed-in user sends only as
 * themselves: a foreign author is a 403, a blank one is filled. A bot-authored
 * or author-less delivery would land in the default user's chat, so it is a
 * 403 too (TASK-4018).
 */
const USER_AUTHORED_WRITE_PATHS = new Set(["/v1/inter-bot-deliveries", "/v1/inter-bot-deliveries/batch"]);
/** Routes that only make sense for a bound user; unbound requests get 401. */
const USER_REQUIRED_PATHS = new Set(["/v1/system/events"]);

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isExempt(path: string): boolean {
  // TASK-3093: the OpenAPI document is the route contract itself, so it never
  // lists its own path; it carries no user scope (Ops › Raw API, Studio).
  if (path === "/openapi.json") return true;
  return path === "/v1/profiles" || path.startsWith("/v1/profiles/");
}

/**
 * Optional query carriers whose *absence* means something upstream, so they
 * are checked but never injected. `/v1/ws?config_only=true` rejects any user
 * scope (event_stream.py: config_only requires no user or bot scope).
 */
function skipQueryInjection(path: string, target: URL): boolean {
  return path === "/v1/ws" && target.searchParams.get("config_only") === "true";
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function badBody(c: Context): Response {
  return c.json({ error: "Request body must be a JSON object", code: "invalid_body" }, 400);
}

/**
 * Bind `target`/`options` to the request's user in place. Returns a Response
 * to send instead of proxying, or null to continue.
 */
export async function bindUpstreamUser(
  c: Context,
  target: URL,
  options: RequestInit,
  source: UpstreamContractSource = upstreamContract,
): Promise<Response | null> {
  let path = target.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* match on the raw path */
  }

  // Deprecated upstream: records an answer then 410s. Nothing in BawtHub calls
  // it; refuse it here so it can't record anything for anyone.
  if (path === "/v1/chat/tool-result") {
    return c.json({ error: "Gone — use /v1/chat/questions/{id}/answer", code: "gone" }, 410);
  }

  const user = requestUser(c);
  // Legacy bootstrap can create a bot before a subject is bound, but cannot
  // name an audience for the service-initiated first chat.
  if (!user && c.req.method === "POST" &&
    /^\/v1\/setup\/(?:first-bot|bot-presets)\/*$/.test(path)) {
    for (const key of CLIENT_USER_KEYS) target.searchParams.delete(key);
  }
  // A per-user ledger read never passes unbound: without a user it would read
  // whatever user_id the caller names (TASK-1745).
  if (!user && USER_REQUIRED_PATHS.has(path)) {
    return c.json({ error: "A signed-in user is required", code: "user_required" }, 401);
  }
  // Profiles are otherwise admin-exempt, but never turn the current person
  // into a service and invalidate their own selected-subject sign-in.
  const profilePath = path.replace(/\/+$/, "");
  const profileId = /^\/v1\/profiles\/user\/([^/]+)$/i.exec(profilePath)?.[1].trim().toLowerCase();
  if (user && c.req.method === "PATCH" && profileId === user.trim().toLowerCase()
    && typeof options.body === "string") {
    try {
      if (JSON.parse(options.body)?.is_service === true) {
        return c.json({ error: "Your current user cannot be made a service identity", code: "self_service_identity" }, 409);
      }
    } catch { /* Upstream validates malformed JSON. */ }
  }
  // TASK-3183: a window's row events (bell entry text) are read only for a
  // user this request established. A client never chooses `rows`; an unbound
  // window naming a user_id keeps its ws scope but never gets that user's rows.
  // Stripped on every route and set only on the canonical one, so an alias
  // (trailing slash, which FastAPI redirects to /v1/ws) never carries a
  // client's flag (codex r2 blocker 1).
  target.searchParams.delete("rows");
  if (user && path.replace(/\/+$/, "") === "/v1/ws" && target.searchParams.get("config_only") !== "true") {
    target.searchParams.set("rows", "true");
  }
  // No user: an unauthenticated prod/internal caller (policy `anonymous`) or
  // first-run bootstrap — userGuard already decided this request may pass.
  if (!user || isExempt(path)) return null;

  let carriers: RouteUserCarriers | null;
  try {
    carriers = await source.resolve(c.req.method, path); // llm-bawt routes on the decoded path
  } catch (err) {
    if (err instanceof UpstreamContractUnavailable) {
      return c.json({ error: "Upstream contract unavailable", code: "upstream_contract_unavailable" }, 503);
    }
    throw err;
  }
  if (!carriers) return c.json({ error: "Unknown route", code: "unknown_route" }, 404);

  // 1a. Query.
  for (const key of CLIENT_USER_KEYS) {
    if (target.searchParams.getAll(key).some((value) => value.trim() !== user)) return userMismatch(c);
  }

  // 1b. Path.
  const segments = target.pathname.split("/").slice(1);
  for (const name of carriers.path) {
    const index = carriers.paramSegments[name];
    const value = index === undefined ? null : decodeSegment(segments[index] ?? "");
    if (value !== user) return userMismatch(c);
  }

  // 1c. Body.
  const rawBody = typeof options.body === "string" ? options.body : null;
  let parsed: Record<string, unknown> | null = null;
  if (rawBody && rawBody.trim()) {
    let value: unknown;
    let parsedOk = true;
    try {
      value = JSON.parse(rawBody);
    } catch {
      parsedOk = false;
    }
    if (parsedOk && isObject(value)) parsed = value;
    else if (carriers.body.length > 0) return badBody(c);
  } else if (options.body != null && carriers.body.length > 0) {
    return badBody(c); // a non-text body on a JSON-user route
  }
  if (parsed) {
    for (const key of CLIENT_USER_KEYS) {
      if (!(key in parsed)) continue;
      const value = parsed[key];
      if (value === null || value === undefined || value === "") continue;
      if (typeof value !== "string" || value.trim() !== user) return userMismatch(c);
    }
  }

  // 1d. A delivery's author (upstream lower-cases the type).
  let authorFilled = false;
  const method = c.req.method;
  if (parsed && method === "POST" && USER_AUTHORED_WRITE_PATHS.has(path.replace(/\/+$/, ""))) {
    const type = parsed.author_entity_type;
    if (typeof type !== "string" || type.trim().toLowerCase() !== "user") {
      return c.json({ error: "Messages sent from BawtHub must be from the signed-in user", code: "user_author_required" }, 403);
    }
    const author = parsed.author_entity_id;
    if (author === undefined || author === null || author === "") {
      parsed.author_entity_id = user;
      authorFilled = true;
    } else if (typeof author !== "string" || author.trim() !== user) {
      return userMismatch(c);
    }
  }

  // 2. Inject declared, absent fields.
  if (!skipQueryInjection(path, target)) {
    for (const field of carriers.query) if (!target.searchParams.has(field)) target.searchParams.set(field, user);
  }
  if (authorFilled && parsed && !(carriers.body.length > 0)) writeJsonBody(options, parsed);
  if (carriers.body.length > 0 && method !== "GET" && method !== "HEAD") {
    const record = parsed ?? {};
    let changed = parsed === null || authorFilled;
    for (const field of carriers.body) {
      const value = record[field];
      if (value === undefined || value === null || value === "") {
        record[field] = user;
        changed = true;
      }
    }
    if (changed) writeJsonBody(options, record);
  }
  return null;
}

function writeJsonBody(options: RequestInit, record: Record<string, unknown>): void {
  options.body = JSON.stringify(record);
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "application/json");
  options.headers = Object.fromEntries(headers.entries());
}
