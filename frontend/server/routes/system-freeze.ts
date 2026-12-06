/**
 * The operator freeze (TASK-1233).
 *
 * GET  /api/system/freeze                 — live freezes; any request user (picker included).
 *                                          An llm-bawt without the gates API (404) is not frozen.
 * POST /api/system/freeze                 — freeze: {reason, ttlSeconds}
 * POST /api/system/freeze/:gateId/thaw    — thaw: {override?}
 *
 * Freezing and thawing need a verified person: a signed-in session or a
 * trusted identity proxy. A picked user, a bot or a cron job gets 403, so the
 * rule holds whatever the UI shows. The actor llm-bawt records is that
 * verified user id; the client never names one. llm-bawt is called with the
 * service token (lib/auth/adminGates.ts), never with a forwarded user claim.
 *
 * Overriding another's freeze requires an explicit `override: true` and
 * operator authority: an admin session when sessions are on, or the existing
 * verified-person trust when sessions are off. Own thaw is unchanged.
 *
 * `/api/system` is in both Traefik frontend-api label lists.
 */

import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import { adminGates, GatesUnavailable, type AdminGatesClient, type GatesReply } from "../lib/auth/adminGates";
import { requestUser, requestUserIsAdmin, userRequired } from "../lib/identity/requestUser";
import { isRecord, noStore, readJsonBody as readBody, refuse, verifiedPerson as manager } from "../lib/systemRoutes";
import { FREEZE_ACTOR_RE, validateFreezeInput, type FreezeScope, type SystemFreeze } from "@/lib/systemGate";

export interface SystemFreezeDeps {
  gates: Pick<AdminGatesClient, "status" | "freeze" | "thaw">;
  /** Where an unverified viewer can get verified (auth/deployment.ts manageSignInAt). */
  signInAt?: "here" | string | null;
}

const GATE_ID_RE = /^[1-9]\d{0,15}$/;

const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((name) => typeof name === "string");
const isTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

/** llm-bawt's scope JSON: exactly one of all_agents, bots, backends. */
function toScope(raw: unknown): FreezeScope | null {
  if (!isRecord(raw)) return null;
  if (raw.all_agents === true) return { allAgents: true, bots: [], backends: [] };
  if (isNames(raw.bots)) return { allAgents: false, bots: raw.bots, backends: [] };
  if (isNames(raw.backends)) return { allAgents: false, bots: [], backends: raw.backends };
  return null;
}

/** One llm-bawt freeze in BawtHub's shape, or null when it isn't one. */
function toFreeze(raw: unknown, viewer: string | null): SystemFreeze | null {
  if (!isRecord(raw) || !Number.isSafeInteger(raw.gate_id) || typeof raw.actor !== "string"
    || (raw.reason !== null && typeof raw.reason !== "string")
    || !isTime(raw.created_at) || !isTime(raw.expires_at)) return null;
  const scope = toScope(raw.scope);
  if (!scope) return null;
  return {
    gateId: raw.gate_id as number, actor: raw.actor, reason: raw.reason as string | null, scope,
    createdAt: raw.created_at, expiresAt: raw.expires_at, mine: viewer !== null && raw.actor === viewer,
    admitUser: raw.admit_user === true,
  };
}

class BadUpstream extends Error {}

function freezeOf(body: unknown, viewer: string | null): SystemFreeze {
  const freeze = toFreeze(isRecord(body) ? body.freeze : null, viewer);
  if (!freeze) throw new BadUpstream("freeze missing from llm-bawt's answer");
  return freeze;
}

/** Maps a failure to reach a usable llm-bawt answer to 503. */
async function guarded(c: Context<AppEnv>, route: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof GatesUnavailable) {
      console.error(`[system-freeze] ${route}: ${err.code}: ${err.message}`);
      return refuse(c, 503, err.code, "The freeze service is unavailable");
    }
    if (err instanceof BadUpstream) {
      console.error(`[system-freeze] ${route}: ${err.message}`);
      return refuse(c, 503, "gates_bad_response", "The freeze service gave an unexpected answer");
    }
    throw err;
  }
}

/** The 4xx llm-bawt answers that the browser sees, in BawtHub's shape. */
function upstreamRefusal(c: Context<AppEnv>, reply: GatesReply, viewer: string): Response {
  const detail = isRecord(reply.body) ? reply.body.detail : undefined;
  if (reply.status === 409 && detail === "already_frozen") {
    return refuse(c, 409, "already_frozen", "You already have a live freeze", { freeze: freezeOf(reply.body, viewer) });
  }
  if (reply.status === 403 && detail === "not_owner") {
    return refuse(c, 403, "not_owner", "This freeze belongs to someone else; thawing it is an override");
  }
  if (reply.status === 404) return refuse(c, 404, "not_found", "No such freeze");
  if (reply.status === 422) return refuse(c, 400, "invalid_request", "llm-bawt refused the request");
  throw new BadUpstream(`unexpected HTTP ${reply.status}`);
}

export function createSystemFreezeRoutes(deps: SystemFreezeDeps = { gates: adminGates }) {
  const routes = new Hono<AppEnv>();

  routes.get("/api/system/freeze", async (c) => {
    if (!requestUser(c)) return userRequired(c);
    const viewer = manager(c);
    const access = { canManage: viewer !== null, signInAt: viewer !== null ? null : deps.signInAt ?? null };
    return guarded(c, "status", async () => {
      const reply = await deps.gates.status();
      if (reply.status === 404) {
        // An older llm-bawt has no gates, so nothing is frozen: not an error.
        noStore(c);
        return c.json({ frozen: false, freezes: [], supported: false, maxTtlSeconds: null, ...access });
      }
      const body = reply.body;
      if (reply.status !== 200 || !isRecord(body) || !Array.isArray(body.freezes)
        || !Number.isSafeInteger(body.max_ttl_seconds)) throw new BadUpstream(`status HTTP ${reply.status}`);
      const freezes = body.freezes.map((raw) => toFreeze(raw, viewer));
      if (freezes.some((freeze) => freeze === null)) throw new BadUpstream("malformed freeze in status");
      noStore(c);
      return c.json({
        frozen: freezes.length > 0, freezes, supported: true, maxTtlSeconds: body.max_ttl_seconds, ...access,
      });
    });
  });

  routes.post("/api/system/freeze", async (c) => {
    const actor = manager(c);
    if (!actor) return refuse(c, 403, "sign_in_required", "Sign in to freeze the system");
    if (!FREEZE_ACTOR_RE.test(actor)) return refuse(c, 422, "actor_invalid", "Your user id can't be recorded as a freeze owner");
    const input = validateFreezeInput(await readBody(c));
    if (typeof input === "string") return refuse(c, 400, "invalid_request", input);
    return guarded(c, "freeze", async () => {
      const reply = await deps.gates.freeze({ actor, ...input });
      if (reply.status !== 201) return upstreamRefusal(c, reply, actor);
      const freeze = freezeOf(reply.body, actor);
      console.info(`[system-freeze] ${actor} froze gate ${freeze.gateId} until ${freeze.expiresAt}`);
      noStore(c);
      return c.json({ freeze }, 201);
    });
  });

  routes.post("/api/system/freeze/:gateId/thaw", async (c) => {
    const actor = manager(c);
    if (!actor) return refuse(c, 403, "sign_in_required", "Sign in to thaw the system");
    if (!FREEZE_ACTOR_RE.test(actor)) return refuse(c, 422, "actor_invalid", "Your user id can't be recorded as a freeze owner");
    const gateId = c.req.param("gateId");
    if (!GATE_ID_RE.test(gateId)) return refuse(c, 404, "not_found", "No such freeze");
    const body = await readBody(c);
    if (!isRecord(body) || Object.keys(body).some((key) => key !== "override")
      || (body.override !== undefined && typeof body.override !== "boolean")) {
      return refuse(c, 400, "invalid_request", "Expected {override?: boolean}");
    }
    const override = body.override === true;
    if (override && !requestUserIsAdmin(c)) {
      return refuse(c, 403, "admin_required", "Administrator access is required to override a freeze");
    }
    return guarded(c, "thaw", async () => {
      const reply = await deps.gates.thaw(Number(gateId), { actor, override });
      if (reply.status !== 200) return upstreamRefusal(c, reply, actor);
      const freeze = freezeOf(reply.body, actor);
      const result = reply.body as { released?: unknown; override?: unknown };
      if (typeof result.released !== "boolean" || typeof result.override !== "boolean") {
        throw new BadUpstream("thaw result missing released/override");
      }
      if (result.released) {
        console.info(`[system-freeze] ${actor} thawed gate ${freeze.gateId}${result.override ? ` (override of ${freeze.actor})` : ""}`);
      }
      noStore(c);
      return c.json({ freeze, released: result.released, override: result.override });
    });
  });

  return routes;
}

