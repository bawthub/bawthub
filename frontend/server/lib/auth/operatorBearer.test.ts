/** TASK-2370: who gets llm-bawt's service bearer added, and on which routes. */
import assert from "node:assert/strict";
import test from "node:test";
import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { setRequestUser, type RequestUserInfo } from "../identity/requestUser";
import { setServiceCaller, type ServiceCaller } from "../identity/serviceCaller";
import { boundDecisionBody, operatorAuthorization } from "./operatorBearer";
import { LLM_RULES } from "./routeRules";
import { ServiceTokenError } from "./serviceToken";

const TOKEN = "t".repeat(40);

/** Who gets the bearer on a route: any person, an admin, a proven admin, or null for nobody. */
function operatorRoute(method: string, path: string): "own" | "admin" | "reveal" | null {
  const rule = LLM_RULES.match(method, path);
  if (!rule?.bearer) return null;
  return rule.via ? "reveal" : rule.who === "admin" ? "admin" : "own";
}

test("only the bearer-protected llm-bawt routes are operator routes", () => {
  assert.equal(operatorRoute("GET", "/v1/tool-approval-requests"), "own");
  assert.equal(operatorRoute("POST", "/v1/chat/approvals/abc/resolve"), "own");
  assert.equal(operatorRoute("GET", "/v1/guidance"), "own");
  assert.equal(operatorRoute("POST", "/v1/guidance/proposals/12/decide"), "own");
  assert.equal(operatorRoute("POST", "/v1/guidance/proposals/12/approve"), null);
  assert.equal(operatorRoute("PATCH", "/v1/tool-approval-policies/7"), "admin");
  assert.equal(operatorRoute("POST", "/v1/ops/operations/bawthub.release-prod/soft-delete"), "admin");
  assert.equal(operatorRoute("POST", "/v1/ops/jobs/j1/cancel"), "admin");
  assert.equal(operatorRoute("POST", "/v1/ops/jobs/j1/release-holds"), "admin");
  assert.equal(operatorRoute("POST", "/v1/ops/catalog-proposals/b1/decide"), "admin");
  assert.equal(operatorRoute("GET", "/v1/ops/catalog-proposals"), "admin");
  assert.equal(operatorRoute("PUT", "/v1/search/settings"), "admin");
  assert.equal(operatorRoute("POST", "/v1/search/providers/brave/test"), "admin");
  assert.equal(operatorRoute("GET", "/v1/search/settings"), null);
  assert.equal(operatorRoute("POST", "/v1/skills/sources"), "admin");
  for (const action of ["check", "update", "rollback"]) {
    assert.equal(operatorRoute("POST", `/v1/skills/sources/team/${action}`), "admin");
  }
  assert.equal(operatorRoute("DELETE", "/v1/skills/sources/team"), "admin");
  assert.equal(operatorRoute("GET", "/v1/skills/sources"), null);
  assert.equal(operatorRoute("POST", "/v1/ops/host-access"), "admin");
  assert.equal(operatorRoute("PATCH", "/v1/ops/host-access/h1"), "admin");
  assert.equal(operatorRoute("DELETE", "/v1/ops/host-access/h1"), "admin");
  assert.equal(operatorRoute("POST", "/v1/ops/host-access/h1/confirm-host-key"), "admin");
  assert.equal(operatorRoute("PATCH", "/v1/ops/helper-pcs/1"), "admin");
  assert.equal(operatorRoute("DELETE", "/v1/ops/helper-pcs/1"), "admin");
  assert.equal(operatorRoute("GET", "/v1/ops/helper-pcs"), null);
  // TASK-2942: bot secrets only; the shared auth-secrets route never gets the bearer.
  assert.equal(operatorRoute("GET", "/v1/internal/bot-secrets"), "admin");
  assert.equal(operatorRoute("PUT", "/v1/internal/bot-secrets/api-key"), "admin");
  assert.equal(operatorRoute("PATCH", "/v1/internal/bot-secrets/api-key"), "admin");
  assert.equal(operatorRoute("DELETE", "/v1/internal/bot-secrets/api-key"), "admin");
  // TASK-3871: the one route that returns a value has its own, stricter scope.
  assert.equal(operatorRoute("POST", "/v1/internal/bot-secrets/api-key/reveal"), "reveal");
  assert.equal(operatorRoute("GET", "/v1/internal/bot-secrets/api-key/reveal"), null);
  // TASK-4919: the person's own report, and the admin's review of what strangers sent.
  assert.equal(operatorRoute("GET", "/v1/bug-reports/BR-1"), "own");
  assert.equal(operatorRoute("POST", "/v1/bug-reports/BR-1/send"), "own");
  assert.equal(operatorRoute("POST", "/v1/bug-reports/BR-1/decline"), "own");
  assert.equal(operatorRoute("GET", "/v1/admin/bug-reports"), "reveal");
  assert.equal(operatorRoute("PATCH", "/v1/admin/bug-reports/bugs/b1"), "reveal");
  // The connection holds the service's key, so the app never passes it on.
  assert.equal(operatorRoute("PUT", "/v1/admin/bug-reports/connection"), null);
  assert.equal(operatorRoute("POST", "/v1/internal/bot-secrets/a/b/reveal"), null);
  for (const bad of ["a/b", "..", "Upper"]) {
    assert.equal(operatorRoute("PUT", `/v1/internal/bot-secrets/${bad}`), null, bad);
  }
  for (const name of ["session-secret", "oidc/authelia", "monitor/ha", "web-push/vapid", "bot/api-key", "bot/a/b", "bot/../session-secret", "bot/Upper"]) {
    for (const verb of ["GET", "PUT", "DELETE"]) {
      assert.equal(operatorRoute(verb, `/v1/internal/secrets/bawthub-auth/${name}`), null, `${verb} ${name}`);
    }
  }
  assert.equal(operatorRoute("GET", "/v1/internal/secrets/bawthub-auth/bot/api-key"), null);
  assert.equal(operatorRoute("PUT", "/v1/models/catalog/endpoints/m/a"), "admin");
  assert.equal(operatorRoute("DELETE", "/v1/models/catalog/endpoints/e1"), "admin");
  assert.equal(operatorRoute("POST", "/v1/models/ollama/pulls"), "admin");
  assert.equal(operatorRoute("DELETE", "/v1/models/ollama/pulls/p1"), "admin");
  assert.equal(operatorRoute("GET", "/v1/models/ollama/pulls"), null);
  assert.equal(operatorRoute("POST", "/v1/models/ollama/context/try"), "admin");
  assert.equal(operatorRoute("POST", "/v1/models/ollama/context"), "admin");
  assert.equal(operatorRoute("POST", "/v1/models/ollama/context/other"), null);
  assert.equal(operatorRoute("GET", "/v1/media/models"), null);
  assert.equal(operatorRoute("GET", "/v1/media/models/available"), "admin");
  assert.equal(operatorRoute("POST", "/v1/media/models"), "admin");
  assert.equal(operatorRoute("POST", "/v1/media/models/test"), "admin");
  assert.equal(operatorRoute("PATCH", "/v1/media/models/7"), "admin");
  assert.equal(operatorRoute("DELETE", "/v1/media/models/7"), "admin");
  assert.equal(operatorRoute("PUT", "/v1/integrations/home-assistant/credentials"), "admin");
  assert.equal(operatorRoute("DELETE", "/v1/integrations/home-assistant"), "admin");
  assert.equal(operatorRoute("POST", "/v1/integrations/google-keep/workspace/verify"), "admin");
  assert.equal(operatorRoute("POST", "/v1/integrations/email/test"), "admin");
  assert.equal(operatorRoute("POST", "/v1/integrations/calendar/test"), "admin");
  assert.equal(operatorRoute("PUT", "/v1/integrations/home-assistant/speakers"), "admin");
  assert.equal(operatorRoute("GET", "/v1/integrations/home-assistant/speakers"), null);
  // TASK-2610: every remote MCP server write, including the sign-in callback, is admin; the list read is not.
  for (const [method, target] of [
    ["POST", "/v1/integrations/mcp-servers"], ["PATCH", "/v1/integrations/mcp-servers/tools"],
    ["DELETE", "/v1/integrations/mcp-servers/tools"], ["PUT", "/v1/integrations/mcp-servers/tools/bearer"],
    ["PUT", "/v1/integrations/mcp-servers/tools/grants"], ["POST", "/v1/integrations/mcp-servers/tools/tools"],
    ["POST", "/v1/integrations/mcp-servers/tools/connect"], ["DELETE", "/v1/integrations/mcp-servers/tools/connection"],
    ["GET", "/v1/integrations/mcp-servers/tools/callback"],
  ] as const) assert.equal(operatorRoute(method, target), "admin", `${method} ${target}`);
  assert.equal(operatorRoute("GET", "/v1/integrations/mcp-servers"), null);
  assert.equal(operatorRoute("GET", "/v1/integrations/google-keep/callback"), null);
  assert.equal(operatorRoute("POST", "/v1/providers/openai-api/connect/api-key"), "admin");
  assert.equal(operatorRoute("PUT", "/v1/providers/github/app-config"), "admin");
  // TASK-4548: adding, renaming and removing a named API key.
  assert.equal(operatorRoute("POST", "/v1/providers/anthropic-api/keys"), "admin");
  assert.equal(operatorRoute("PATCH", "/v1/providers/anthropic-api-2/key"), "admin");
  assert.equal(operatorRoute("DELETE", "/v1/providers/anthropic-api-2"), "admin");

  // TASK-3999: account sign-in, the user's notes and rooms, and deleting a bot.
  for (const [method, target] of [
    ...["connect/start", "connect/poll", "login/start", "login/complete", "browser/start", "browser/complete", "browser/cancel"]
      .map((step) => ["POST", `/v1/providers/claude/${step}`]),
    ["POST", "/v1/integrations/google-tasks/connect"],
    ["POST", "/v1/integrations/google-keep/keep/notes"], ["DELETE", "/v1/integrations/google-keep/keep/notes/n1"],
    ["POST", "/v1/integrations/google-keep/keep/notes/n1/replace"],
    ["POST", "/v1/integrations/google-keep/keep/notes/n1/permissions"],
    ["POST", "/v1/integrations/google-keep/keep/notes/n1/permissions/remove"],
    ["POST", "/v1/integrations/nextcloud-talk/login"], ["POST", "/v1/integrations/nextcloud-talk/login/poll"],
    ["POST", "/v1/integrations/nextcloud-talk/bindings/b1/reconnect"],
    ["POST", "/v1/integrations/nextcloud-talk/bindings/b1/bootstrap"],
    ["POST", "/v1/integrations/nextcloud-talk/bindings/b1/bootstrap/complete"],
    ["DELETE", "/v1/integrations/nextcloud-talk/bindings/b1"], ["DELETE", "/v1/integrations/nextcloud-talk/account"],
    ["DELETE", "/v1/integrations/nextcloud-talk"],
    ["DELETE", "/v1/bots/b1/profile"], ["POST", "/v1/bots/b1/purge-data"], ["POST", "/v1/bots/cleanup-orphans"],
  ]) assert.equal(operatorRoute(method, target), "admin", `${method} ${target}`);
  for (const [method, target] of [
    ["GET", "/v1/integrations/google-keep/keep/notes"], ["GET", "/v1/integrations/nextcloud-talk/status"],
    ["GET", "/v1/bots/b1/profile"], ["PATCH", "/v1/bots/b1/profile"], ["POST", "/v1/bots"],
  ]) assert.equal(operatorRoute(method, target), null, `${method} ${target}`);

  // TASK-2369: mutations need the bearer even when API-key admission succeeds.
  for (const [method, path] of [
    ["DELETE", "/v1/history"],
    ["DELETE", "/v1/history/message-1"],
    ["POST", "/v1/history/message-1/keep-full"],
    ["DELETE", "/v1/history/summary/summary-1"],
    ["POST", "/v1/memory/forget"],
    ["POST", "/v1/memory/restore"],
    ["PATCH", "/v1/memory/companion/moments/moment-1"],
    ["DELETE", "/v1/memory/companion/moments/moment-1"],
    ["POST", "/v1/memory/companion/moments/moment-1/restore"],
    ["POST", "/v1/memory/companion/moments/moment-1/revert"],
    ["DELETE", "/v1/memory/companion/moments/moment-1/forever"],
    ["POST", "/v1/memory/companion/update"],
    ["POST", "/v1/memory/companion/update/update-1/apply"],
    ["POST", "/v1/memory/companion/update/update-1/discard"],
  ]) assert.equal(operatorRoute(method, path), "own", `${method} ${path}`);
  for (const [method, path] of [
    ["POST", "/v1/history/summarize"],
    ["POST", "/v1/history/summarize/rebuild"],
    ["PUT", "/v1/memory/companion/switch"],
    ["POST", "/v1/turn-logs/turn-1/wipe"],
  ]) assert.equal(operatorRoute(method, path), "admin", `${method} ${path}`);

  // Reads, the Run button's dispatch and bot-trusting routes never get it.
  for (const [method, path] of [
    ["GET", "/v1/tool-approval-policies/bundle"],
    ["GET", "/v1/ops/operations"],
    ["POST", "/v1/ops/jobs"],
    ["POST", "/v1/ops/operator-jobs"],
    ["GET", "/v1/models/catalog/endpoints"],
    ["GET", "/v1/integrations"],
    ["POST", "/v1/chat/approvals/a/b/resolve"],
    ["PATCH", "/v1/tool-approval-policies/7/extra"],
    ["GET", "/v1/history"],
    ["GET", "/v1/history/summary/summary-1"],
    ["PATCH", "/v1/history/summary/summary-1"],
    ["GET", "/v1/history/summarize/preview"],
    ["POST", "/v1/memory/forget/extra"],
    ["POST", "/v1/history/search_all"],
    ["POST", "/v1/history/timeline/anchors"],
    ["POST", "/v1/chat/completions"],
    ["GET", "/v1/turn-logs/turn-1"],
  ] as const) {
    assert.equal(operatorRoute(method, path), null, `${method} ${path}`);
  }
});

interface Case {
  user?: RequestUserInfo;
  caller?: ServiceCaller;
  token?: () => string | null;
}

async function authorize(spec: Case): Promise<{ status: number; body: Record<string, unknown> }> {
  const app = new Hono<AppEnv>();
  app.get("/", (c: Context) => {
    if (spec.user) setRequestUser(c, spec.user);
    if (spec.caller) setServiceCaller(c, spec.caller);
    const result = operatorAuthorization(c, spec.token ?? (() => TOKEN));
    return typeof result === "string" ? c.json({ authorization: result }) : result;
  });
  const response = await app.request("/");
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

const alice: RequestUserInfo = { id: "alice", email: null, via: "picker" };

test("a person gets the bearer; a bot, a job or nobody never does, whatever the guard decided", async () => {
  const person = await authorize({ user: alice });
  assert.deepEqual([person.status, person.body.authorization], [200, `Bearer ${TOKEN}`]);
  for (const spec of [
    { user: alice, caller: { kind: "bot", botId: "byte", verified: true } },
    { user: { ...alice, via: "bot" }, caller: { kind: "bot", botId: "byte", verified: true, actingUser: "alice" } },
    { user: alice, caller: { kind: "cron", job: "x", verified: false } },
    {},
  ] satisfies Case[]) {
    const { status, body } = await authorize(spec);
    assert.deepEqual([status, body.code, body.authorization], [403, "operator_required", undefined]);
  }
});

test("a missing or unusable token is a 503, not a silent unauthenticated call", async () => {
  const missing = await authorize({ user: alice, token: () => null });
  assert.deepEqual([missing.status, missing.body.code], [503, "service_token_unconfigured"]);
  const broken = await authorize({ user: alice, token: () => { throw new ServiceTokenError("short"); } });
  assert.deepEqual([broken.status, broken.body.code], [503, "service_token_invalid"]);
  for (const { body } of [missing, broken]) assert.equal(body.detail, body.error);
});

test("a catalog-proposal decision is recorded as the authorized person, not the client's actor", async () => {
  const app = new Hono<AppEnv>();
  app.get("/", (c: Context) => {
    setRequestUser(c, alice);
    return c.json({
      decide: boundDecisionBody(c, "POST", "/v1/ops/catalog-proposals/b1/decide", '{"approve":true,"actor":"mallory"}'),
      other: boundDecisionBody(c, "PATCH", "/v1/ops/operations/x", '{"actor":"mallory"}'),
    });
  });
  const body = await (await app.request("/")).json() as { decide: string; other: string | null };
  assert.deepEqual(JSON.parse(body.decide), { approve: true, actor: "alice" });
  assert.equal(body.other, null);
});
