/**
 * The service bearer on llm-bawt's operator writes (TASK-2370).
 *
 * llm-bawt refuses approval resolution and policy writes, ops catalog writes,
 * model catalog writes, integration credentials and provider connections,
 * plus history/memory/summary mutations when mutation auth is enabled
 * (TASK-2369), without the service token. The API key admits the caller but
 * does not grant this mutation authority. The proxies add it here, after
 * BawtHub's own person check: a bound user who is
 * not a bot or cron caller and, with sign-in on, an admin. Approval listing
 * and resolution act only on the user's own requests (llm-bawt checks the
 * owner), so they need a person but no admin. History and memory mutations
 * also use that scope: the generic proxy binds user_id before adding the
 * bearer. Summary mutations have no user selector and therefore need admin.
 *
 * The lists are exactly the llm-bawt routes that require the bearer
 * (llm-bawt tests/test_service_bearer_writes.py and the conditional mutation
 * routes in service/routes/{history_pages,history_summaries,memory}.py),
 * minus `POST /v1/ops/jobs`
 * and `/v1/ops/operator-jobs`: the operator Run button goes through
 * /api/chat/ops/run, which needs a verified person. Never widen this to every
 * route: operator-jobs and bot grants trust an asserted operator whenever the
 * bearer is present.
 */

import type { Context } from "hono";
import { requestUser, requestUserIsAdmin, verifiedUser } from "../identity/requestUser";
import { serviceCaller } from "../identity/serviceCaller";
import { readServiceToken, ServiceTokenError } from "./serviceToken";

type Route = readonly [method: string, path: RegExp];

const SEG = "[^/]+";
/** llm-bawt's bot secret short name (secret_store.valid_bot_secret_name). */
const BOT_SECRET = "[a-z0-9][a-z0-9_.-]{0,62}";
const path = (pattern: string) => new RegExp(`^${pattern}$`);

/** Routes on the user's own records: a person is enough. */
const OWN_RECORD_ROUTES: readonly Route[] = [
  ["GET", path("/v1/tool-approval-requests")],
  ["POST", path(`/v1/chat/approvals/${SEG}/resolve`)],
  ["DELETE", path("/v1/history")],
  ["DELETE", path(`/v1/history/${SEG}`)],
  // TASK-3893: undo the cut on a spoken reply; llm-bawt limits it to that user's reply.
  ["POST", path(`/v1/history/${SEG}/keep-full`)],
  ["POST", path("/v1/memory/(?:forget|restore)")],
  ["PATCH", path(`/v1/memory/companion/moments/${SEG}`)],
  ["DELETE", path(`/v1/memory/companion/moments/${SEG}`)],
  ["GET", path("/v1/guidance")],
  ["POST", path(`/v1/guidance/proposals/${SEG}/decide`)],
];

/** Tenant-wide configuration: a person who is an admin once sign-in is on. */
const ADMIN_ROUTES: readonly Route[] = [
  ["POST", path("/v1/history/summarize")],
  ["POST", path("/v1/history/summarize/rebuild")],
  ["DELETE", path(`/v1/history/summary/${SEG}`)],
  // TASK-3469: permanent turn wipe has no user selector.
  ["POST", path(`/v1/turn-logs/${SEG}/wipe`)],
  ["POST", path("/v1/tool-approval-policies")],
  ["POST", path("/v1/tool-approval-policies/seed-defaults")],
  ["PATCH", path(`/v1/tool-approval-policies/${SEG}`)],
  ["DELETE", path(`/v1/tool-approval-policies/${SEG}`)],
  ["POST", path("/v1/admin/reload-tool-approval-policies")],
  // TASK-3840: whether bots may use admin routes, and what they did there.
  ["GET", path("/v1/admin/bot-admin-access")],
  ["PUT", path("/v1/admin/bot-admin-access")],
  ["POST", path("/v1/ops/operations")],
  ["PATCH", path(`/v1/ops/operations/${SEG}`)],
  ["POST", path(`/v1/ops/operations/${SEG}/(?:soft-delete|enable)`)],
  ["POST", path("/v1/ops/seed-defaults")],
  // TASK-2630: applying a bot-proposed catalog edit is a catalog write.
  ["GET", path("/v1/ops/catalog-proposals")],
  ["POST", path(`/v1/ops/catalog-proposals/${SEG}/decide`)],
  ["POST", path(`/v1/ops/jobs/${SEG}/cancel`)],
  ["POST", path("/v1/ops/host-access")],
  ["PATCH", path(`/v1/ops/host-access/${SEG}`)],
  ["DELETE", path(`/v1/ops/host-access/${SEG}`)],
  ["POST", path(`/v1/ops/host-access/${SEG}/confirm-host-key`)],
  ["PUT", path(`/v1/models/catalog/(?:models|access-paths)/${SEG}`)],
  ["DELETE", path(`/v1/models/catalog/(?:models|access-paths|endpoints)/${SEG}`)],
  ["PUT", path(`/v1/models/catalog/endpoints/${SEG}/${SEG}`)],
  ["PATCH", path(`/v1/models/catalog/endpoints/${SEG}/${SEG}`)],
  // TASK-3715: starting and cancelling downloads on the tenant's Ollama server.
  ["POST", path("/v1/models/ollama/pulls")],
  ["DELETE", path(`/v1/models/ollama/pulls/${SEG}`)],
  // TASK-3744: trying and setting a model's context size there.
  ["POST", path("/v1/models/ollama/context(?:/try)?")],
  ["PUT", path(`/v1/integrations/${SEG}/(?:workspace|credentials|client)`)],
  // Verify swaps the tenant's live connection, so it is guarded like the save.
  ["POST", path(`/v1/integrations/${SEG}/workspace/verify`)],
  // TASK-3038: the email Test button logs in with the saved mailbox credentials.
  ["POST", path("/v1/integrations/email/test")],
  // TASK-3818: which speakers bots may announce on.
  ["PUT", path("/v1/integrations/home-assistant/speakers")],
  ["DELETE", path(`/v1/integrations/${SEG}`)],
  // Remote MCP servers (TASK-2610): add, edit, sign in, grant and test.
  ["POST", path("/v1/integrations/mcp-servers")],
  ["PATCH", path(`/v1/integrations/mcp-servers/${SEG}`)],
  ["DELETE", path(`/v1/integrations/mcp-servers/${SEG}`)],
  ["PUT", path(`/v1/integrations/mcp-servers/${SEG}/(?:bearer|grants)`)],
  ["POST", path(`/v1/integrations/mcp-servers/${SEG}/(?:tools|connect)`)],
  ["DELETE", path(`/v1/integrations/mcp-servers/${SEG}/connection`)],
  // Completing a sign-in stores the tenant's credential, so it needs the same admin as starting it.
  ["GET", path(`/v1/integrations/mcp-servers/${SEG}/callback`)],
  ["POST", path(`/v1/providers/${SEG}/connect/(?:api-key|endpoint)`)],
  ["DELETE", path(`/v1/providers/${SEG}`)],
  // TASK-3033: adding a Claude subscription creates catalog rows.
  ["POST", path("/v1/providers/claude/accounts")],
  ["PUT", path("/v1/providers/github/app-config")],
  ["POST", path("/v1/providers/github/repos")],
  ["POST", path("/v1/skills/sources")],
  ["POST", path(`/v1/skills/sources/${SEG}/(?:check|update|rollback)`)],
  ["DELETE", path(`/v1/skills/sources/${SEG}`)],
  // TASK-2942: secrets the user gives bots (names and dates; write-only values).
  // Bot secrets only; the shared bawthub-auth secrets route stays server-only.
  ["GET", path("/v1/internal/bot-secrets")],
  ["PUT", path(`/v1/internal/bot-secrets/${BOT_SECRET}`)],
  ["DELETE", path(`/v1/internal/bot-secrets/${BOT_SECRET}`)],
];

/**
 * TASK-3871: a stored secret's value, for the person's own browser. Needs an
 * admin whose identity was proven: a picked user (sign-in off) is refused, and
 * so are bots, even with "Let bots change admin settings" on.
 */
const REVEAL_ROUTES: readonly Route[] = [
  ["POST", path(`/v1/internal/bot-secrets/${BOT_SECRET}/reveal`)],
];

export type OperatorScope = "own" | "admin" | "reveal";

const matches = (routes: readonly Route[], verb: string, target: string) =>
  routes.some(([method, pattern]) => method === verb && pattern.test(target));

/**
 * Whether llm-bawt needs the service bearer for `method` on the decoded,
 * normalized backend `target` path, and who may have it added; null when not.
 */
export function operatorRoute(method: string, target: string): OperatorScope | null {
  const verb = method.toUpperCase();
  if (matches(OWN_RECORD_ROUTES, verb, target)) return "own";
  if (matches(REVEAL_ROUTES, verb, target)) return "reveal";
  return matches(ADMIN_ROUTES, verb, target) ? "admin" : null;
}

export interface OperatorBearerDeps {
  token: () => string | null;
}

const defaultDeps: OperatorBearerDeps = { token: () => readServiceToken() };

function refusal(c: Context, status: 403 | 503, code: string, error: string): Response {
  c.header("Cache-Control", "no-store");
  return c.json({ error, code, detail: code }, status);
}

/**
 * The `Authorization` value for this request's operator call, or the Response
 * to send instead. A refusal is never a 401: the browser reads a 401 as
 * "choose a user" and would drop its selection.
 */
export function operatorAuthorization(
  c: Context, scope: OperatorScope, deps: OperatorBearerDeps = defaultDeps,
): string | Response {
  if (serviceCaller(c)) {
    return refusal(c, 403, "operator_required", "Bots and scheduled jobs can't make this change; a person must make it in BawtHub");
  }
  if (!requestUser(c)) return refusal(c, 403, "sign_in_required", "Choose or sign in as a user to make this change");
  if (scope !== "own" && !requestUserIsAdmin(c)) {
    return refusal(c, 403, "admin_required", scope === "reveal" ? "Only an admin can see this" : "Only an admin can make this change");
  }
  if (scope === "reveal") {
    const via = verifiedUser(c)?.via;
    if (via !== "session" && via !== "proxy") {
      return refusal(c, 403, "sign_in_required", "Turn on sign-in and sign in to see saved secrets");
    }
  }
  let token: string | null;
  try {
    token = deps.token();
  } catch (err) {
    if (err instanceof ServiceTokenError) {
      return refusal(c, 503, "service_token_invalid", "BawtHub's service token is unusable; this change can't be made");
    }
    throw err;
  }
  if (!token) return refusal(c, 503, "service_token_unconfigured", "BawtHub has no service token; this change can't be made");
  return `Bearer ${token}`;
}

const DECIDE_PROPOSAL = path(`/v1/ops/catalog-proposals/${SEG}/decide`);

/**
 * TASK-2630: a catalog-proposal decision is recorded as the person this
 * request was authorized for, never a client-chosen `actor`. Returns the body
 * to forward, or null when the route is not a decision.
 */
export function boundDecisionBody(c: Context, method: string, target: string, body: string | undefined): string | null {
  if (method.toUpperCase() !== "POST" || !DECIDE_PROPOSAL.test(target)) return null;
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(body ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch { /* llm-bawt refuses the missing approve field */ }
  return JSON.stringify({ ...parsed, actor: requestUser(c) });
}

