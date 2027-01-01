/**
 * The one place that decides whether a request may use a route, from the
 * table in lib/auth/routeRules.ts. It runs after the caller is known
 * (serviceAuth, authMiddleware, userGuard) and before any handler, on the API
 * and on voice WebSocket upgrades alike.
 *
 * A refusal says what the person can do about it. Only "no user" is a 401: the
 * browser reads a 401 as "choose a user" and would drop its selection.
 */

import type { Context, Next } from "hono";
import { BROWSER_CHECK_ENTITY_ID } from "../lib/auth/browserCheck";
import { backendPath, llmTarget, ruleFor, type RouteRule } from "../lib/auth/routeRules";
import { requestUser, requestUserIsAdmin, requestUserSignedInThemselves, requestUserVia, userRequired } from "../lib/identity/requestUser";
import { serviceCaller } from "../lib/identity/serviceCaller";
import { llmFetch } from "../lib/llmFetch";

export interface Refusal {
  code: "user_required" | "operator_required" | "person_required" | "admin_required" | "sign_in_required";
  error: string;
}

const NO_USER: Refusal = { code: "user_required", error: "Select a user" };
const NOT_A_PERSON: Refusal = {
  code: "operator_required", error: "Bots and scheduled jobs can't do this; a person must do it in BawtHub",
};
const CHECK_ACCOUNT: Refusal = {
  code: "person_required", error: "The account bots use to check the app can't do this; a person must",
};
const NOT_ADMIN: Refusal = { code: "admin_required", error: "Only an admin can do this" };
const NOT_PROVEN: Refusal = { code: "sign_in_required", error: "Turn on sign-in and sign in to do this" };
const NOT_THEIR_SIGN_IN: Refusal = { code: "sign_in_required", error: "Sign in with your password or passkey to do this" };

/** Why this caller may not use a route with `rule`, or null when they may. */
export function refusal(c: Context, rule: RouteRule): Refusal | null {
  if (rule.who === "public") return null;
  const caller = serviceCaller(c);
  const user = requestUser(c);
  const via = requestUserVia(c);
  // A bot or job. One llm-bawt let in for its turn's user (via "bot") is
  // judged as that user below, except where only a person will do.
  if (caller?.verified && rule.service) return null;
  if (rule.service === "only") return NOT_A_PERSON;
  // userGuard admits a request with no user here only while one can be chosen.
  if (!user) return caller?.verified ? NOT_A_PERSON : rule.open ? null : NO_USER;
  if (caller && (rule.bearer || (rule.who !== "user" && via !== "bot"))) return NOT_A_PERSON;
  if (rule.who === "person") {
    if (via === "bot" && !rule.via?.includes("bot")) return NOT_A_PERSON;
    if (user === BROWSER_CHECK_ENTITY_ID) return CHECK_ACCOUNT;
  }
  if (rule.who === "admin" && !requestUserIsAdmin(c)) return NOT_ADMIN;
  if (rule.via && !(via && rule.via.includes(via))) return via === "bot" ? NOT_A_PERSON : NOT_PROVEN;
  if (rule.ownSignIn && !requestUserSignedInThemselves(c)) return NOT_THEIR_SIGN_IN;
  return null;
}

/** Whether this caller may use a route, for a page that shows or hides its control. */
export function mayUse(c: Context, method: string, path: string): boolean {
  const rule = ruleFor(method, path);
  return !!rule && refusal(c, rule) === null;
}

const sameUser = (a: unknown, user: string) => typeof a === "string" && a.trim().toLowerCase() === user.trim().toLowerCase();

/** Every page of a person's own attributes, looking for one id. */
async function ownsAttribute(user: string, id: string): Promise<boolean> {
  const limit = 500;
  for (let offset = 0; ; offset += limit) {
    const query = new URLSearchParams({ entity_type: "user", entity_id: user, limit: String(limit), offset: String(offset) });
    const res = await llmFetch(null, `/v1/profiles/attribute?${query}`, { timeoutMs: 5_000 });
    if (!res.ok) return false;
    const { attributes } = (await res.json()) as { attributes?: { id?: unknown }[] };
    if (!Array.isArray(attributes)) return false;
    if (attributes.some((row) => String(row.id) === id)) return true;
    if (attributes.length < limit) return false;
  }
}

/** Whether a record an admin may change is this user's own (RouteRule.own). */
async function isOwn(c: Context, own: NonNullable<RouteRule["own"]>, user: string): Promise<boolean> {
  try {
    const target = llmTarget(c.req.path);
    const path = target && backendPath(target);
    const last = path?.split("/").at(-1);
    if (!path || !last) return false;
    if (own === "profile") {
      // PATCH /api/llm/profiles/:id names the type in its query, "user" by default.
      const owned = path === `/v1/profiles/user/${last}`
        || (path === `/v1/profiles/${last}` && (c.req.query("entity_type") || "user") === "user");
      return owned && sameUser(last, user);
    }
    if (c.req.method !== "POST") return await ownsAttribute(user, last);
    const body = JSON.parse(await c.req.text()) as { entity_type?: unknown; entity_id?: unknown } | null;
    return body?.entity_type === "user" && sameUser(body.entity_id, user);
  } catch {
    return false;
  }
}

function refuse(c: Context, { code, error }: Refusal): Response {
  c.header("Cache-Control", "no-store");
  // A link opened in its own tab shows a sentence, not JSON.
  if (c.req.method === "GET" && c.req.header("accept")?.includes("text/html")) {
    return c.text(error, code === "user_required" ? 401 : 403);
  }
  // `detail` is what pages show, so it is the sentence; they branch on `code`.
  return code === "user_required" ? userRequired(c) : c.json({ error, code, detail: error }, 403);
}

/** The same check for files outside /api, which share one rule. */
export function ruleGuard(rule: RouteRule) {
  return async (c: Context, next: Next) => {
    const refused = refusal(c, rule);
    return refused ? refuse(c, refused) : next();
  };
}

export async function routeGuard(c: Context, next: Next) {
  const rule = ruleFor(c.req.method, c.req.path);
  if (!rule) {
    c.header("Cache-Control", "no-store");
    return c.json({ error: "Not found", code: "unknown_route" }, 404);
  }
  const refused = refusal(c, rule);
  if (!refused) return next();
  const user = requestUser(c);
  if (refused.code === "admin_required" && rule.own && user && (await isOwn(c, rule.own, user))) return next();
  return refuse(c, refused);
}
