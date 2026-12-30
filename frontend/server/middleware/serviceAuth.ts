/**
 * Service-caller admission (TASK-1467 §7). The only reader of the bot/cron
 * attribution headers and of the bearer on /api/* and the internal port.
 *
 * A valid bearer makes a request a verified service caller in every mode; the
 * headers name which bot or job, and without them it is just "the service".
 *
 * Sessions off: without the bearer, `X-Agent-Bot-Id` / `X-Agent-Cron` are
 * believed as before, unverified, and any other bearer is ignored.
 *
 * Sessions on: only `Authorization: Bearer <service token>` makes a request
 * a service caller. Without the token the headers are ignored, so a forged
 * header earns nothing (the request needs a session or gets 401 from
 * userGuard). A wrong token is 401.
 */

import type { Context, MiddlewareHandler, Next } from "hono";
import { bearerToken, serviceTokenConfigured, serviceTokenMatches } from "../lib/auth/serviceToken";
import { isPersonalToken } from "../lib/auth/personalTokens";
import { setServiceCaller, type ServiceCaller } from "../lib/identity/serviceCaller";

const BOT_HEADER = "x-agent-bot-id";
const CRON_HEADER = "x-agent-cron";
/**
 * The user of the bot's signed turn. llm-bawt's relay sends it only for a
 * route on its bot admin list (service/bot_admin_access.py, TASK-3840), and it
 * counts only beside the service token, which bots never have: a house preview
 * runs without it (TASK-4024).
 */
const TURN_USER_HEADER = "x-agent-turn-user";
/**
 * Whose turn a bot's task write came from (TASK-4689). It says only whose
 * conversation a card it hands over belongs to, and grants nothing: the admin
 * header above is the one that does.
 */
const FOR_USER_HEADER = "x-agent-for-user";
/** Same shape as a bot slug / job name; anything else is not an attribution. */
const CALLER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function attributed(c: Context, verified: boolean): ServiceCaller | "malformed" | null {
  const botId = c.req.header(BOT_HEADER)?.trim();
  if (botId) {
    if (verified && !CALLER_ID_RE.test(botId)) return "malformed";
    const actingUser = verified ? c.req.header(TURN_USER_HEADER)?.trim() : undefined;
    const forUser = verified ? c.req.header(FOR_USER_HEADER)?.trim() : undefined;
    return { kind: "bot", botId, verified, ...(actingUser ? { actingUser } : {}), ...(forUser ? { forUser } : {}) };
  }
  const job = c.req.header(CRON_HEADER)?.trim();
  if (job) return !verified || CALLER_ID_RE.test(job) ? { kind: "cron", job, verified } : "malformed";
  return null;
}

/** Sessions off: today's unverified header attribution, unchanged. */
function legacy(c: Context): void {
  const caller = attributed(c, false);
  if (caller && caller !== "malformed") setServiceCaller(c, caller);
}

function tokenInvalid(c: Context): Response {
  return c.json({ error: "Invalid service token", code: "service_token_invalid" }, 401);
}

export interface ServiceAuthOptions {
  sessions: boolean;
  /** Reject requests without a valid bearer (the internal port). */
  requireToken?: boolean;
  env?: NodeJS.ProcessEnv;
}

export function createServiceAuth({ sessions, requireToken = false, env = process.env }: ServiceAuthOptions): MiddlewareHandler {
  return async function serviceAuth(c: Context, next: Next) {
    const presented = bearerToken(c.req.header("authorization"));
    if (presented && serviceTokenMatches(presented, env)) {
      const caller = attributed(c, true);
      if (caller === "malformed") return c.json({ error: "Malformed caller attribution", code: "caller_malformed" }, 400);
      setServiceCaller(c, caller ?? { kind: "service", verified: true });
      return next();
    }
    // Sessions off, the bearer means nothing yet: llm-bawt may send it
    // before this deployment configures a token (rollout §7(i)).
    if (!sessions) {
      legacy(c);
      return next();
    }
    // A personal connection token is a person, not a service: userGuard's
    // session lookup decides it (TASK-3367). Never on the internal port.
    if (presented && isPersonalToken(presented) && !requireToken) return next();
    if (presented || requireToken) return tokenInvalid(c);
    return next();
  };
}

/** The internal port: the bearer is required wherever a token is configured. */
export function createInternalAuth(env: NodeJS.ProcessEnv = process.env): MiddlewareHandler {
  return serviceTokenConfigured(env)
    ? createServiceAuth({ sessions: true, requireToken: true, env })
    : (_c, next) => next();
}
