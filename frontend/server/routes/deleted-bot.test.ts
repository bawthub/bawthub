// TASK-3403: llm-bawt reports a purged bot; only a verified service caller,
// and only for a bot llm-bawt no longer has.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setServiceCaller } from "../lib/identity/serviceCaller";
import { routeGuard } from "../middleware/routeGuard";
import { createDeletedBotRoutes, llmProfileExists, type DeletedBotDeps } from "./deleted-bot";

function app(opts: { verified?: boolean; exists?: boolean | Error } = {}) {
  const txCalls: string[] = [];
  const model = (name: string) => ({
    deleteMany: async () => { txCalls.push(`${name}.deleteMany`); return { count: name === "botReplyNotification" ? 1 : 0 }; },
    updateMany: async () => { txCalls.push(`${name}.updateMany`); return { count: 0 }; },
    findMany: async () => { txCalls.push(`${name}.findMany`); return []; },
  });
  const tx = new Proxy({}, {
    get: (_t, key: string) => key === "$queryRaw"
      ? async (sql: TemplateStringsArray) => sql.join("").includes("to_regclass") ? [{ present: true }] : []
      : key === "$executeRaw" ? async () => { txCalls.push("$executeRaw"); return 0; }
      : model(key),
  });
  const deps: DeletedBotDeps = {
    profileExists: async () => {
      if (opts.exists instanceof Error) throw opts.exists;
      return opts.exists ?? false;
    },
    db: () => ({ $transaction: (async (fn: (t: unknown) => unknown) => fn(tx)) as never }),
  };
  const a = new Hono<AppEnv>();
  a.use("*", async (c, next) => {
    if (opts.verified !== false) setServiceCaller(c, { kind: "service", verified: true });
    await next();
  });
  a.use("/api/*", routeGuard);
  a.route("/", createDeletedBotRoutes(deps));
  return { a, txCalls };
}

const BEFORE = "2026-12-17T16:00:00.000Z";
const post = (a: Hono<AppEnv>, slug = "probe1", before: string | null = BEFORE) =>
  a.request(`/api/system/bots/${slug}/deleted${before === null ? "" : `?before=${encodeURIComponent(before)}`}`, { method: "POST" });

test("removes the rows and reports counts by column", async () => {
  const { a, txCalls } = app();
  const res = await post(a);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { slug: "probe1", removed: { "BotReplyNotification.botId": 1 } });
  // Sessions go before the identity they Restrict on.
  assert.ok(txCalls.indexOf("agentTaskSession.deleteMany") < txCalls.indexOf("agentConversationIdentity.deleteMany"));
});

test("keep_data=1 (profile-only delete) only unassigns open cards", async () => {
  const { a, txCalls } = app();
  const res = await a.request(`/api/system/bots/probe1/deleted?before=${encodeURIComponent(BEFORE)}&keep_data=1`, { method: "POST" });
  assert.equal(res.status, 200);
  assert.deepEqual(txCalls, ["agentTask.findMany"]);
});

test("refuses a caller without the service token", async () => {
  const { a, txCalls } = app({ verified: false });
  const res = await post(a);
  assert.equal(res.status, 403);
  assert.deepEqual(txCalls, []);
});

test("refuses a bot llm-bawt still has, removing nothing", async () => {
  const { a, txCalls } = app({ exists: true });
  const res = await post(a);
  assert.equal(res.status, 409);
  assert.deepEqual(txCalls, []);
});

test("refuses a non-canonical slug", async () => {
  const { a } = app();
  assert.equal((await post(a, "Probe1")).status, 422);
});

test("requires the time the delete began, not in the future", async () => {
  const { a, txCalls } = app();
  assert.equal((await post(a, "probe1", null)).status, 422);
  assert.equal((await post(a, "probe1", "yesterday")).status, 422);
  assert.equal((await post(a, "probe1", new Date(Date.now() + 3_600_000).toISOString())).status, 422);
  assert.deepEqual(txCalls, []);
});

test("a failed lookup removes nothing", async () => {
  const deps = { fetch: async () => { throw new Error("down"); }, baseUrl: async () => "http://llm", token: () => "t" };
  const lookup = llmProfileExists(deps as never);
  const failing = new Hono<AppEnv>();
  failing.use("*", async (c, next) => { setServiceCaller(c, { kind: "service", verified: true }); await next(); });
  failing.route("/", createDeletedBotRoutes({ profileExists: lookup, db: () => { throw new Error("unreached"); } }));
  const res = await post(failing);
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as { code: string }).code, "bots_unreachable");
});

test("the lookup reads llm-bawt's profile: 404 is deleted, 200 exists", async () => {
  const seen: string[] = [];
  const lookup = (status: number) => llmProfileExists({
    fetch: (async (url: string) => {
      seen.push(url);
      return new Response(JSON.stringify({ detail: "x" }), { status });
    }) as never,
    baseUrl: async () => "http://llm",
    token: () => "t",
  });
  assert.equal(await lookup(404)("probe1"), false);
  assert.equal(await lookup(200)("probe1"), true);
  assert.equal(seen[0], "http://llm/v1/bots/probe1/profile");
});
