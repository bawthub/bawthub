import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import type { BotInfo } from "../lib/botInfo";

// TASK-1329: manual dispatch refuses inactive and unknown bots before it reads or claims the task.
const roster = new Map<string, BotInfo>([
  ["byte", { slug: "byte", tags: [], agent_backend: "claude-code" }],
  ["chat", { slug: "chat", tags: [], agent_backend: "default" }],
  ["dormant", { slug: "dormant", tags: ["coder", "inactive"] }],
  ["blind", { slug: "blind", tags: null }],
]);
const lookups: Array<{ slug: string; fresh?: boolean }> = [];
const taskReads: string[] = [];
const claims: string[] = [];
const busyReads: string[] = [];
let outage = false;
let app: Hono<AppEnv>;

before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: {
    agentProject: { findMany: async () => [] },
  } } });
  mock.module("../lib/llmUrl", { namedExports: { resolveLlmUrl: async () => "http://llm.test" } });
  const origin = await import("../lib/dispatchOrigin");
  mock.module("../lib/dispatchOrigin", { namedExports: {
    ...origin, resolveDispatchOrigin: async () => "http://origin.test",
  } });
  const delivery = await import("../lib/taskDispatchDelivery");
  mock.module("../lib/taskDispatchDelivery", { namedExports: {
    ...delivery, reconcileTaskDispatchDelivery: async () => null,
  } });
  const realBotInfo = await import("../lib/botInfo");
  mock.module("../lib/botInfo", {
    namedExports: {
      ...realBotInfo,
      getBotInfo: async (slug: string, options?: { fresh?: boolean }) => {
        lookups.push({ slug, fresh: options?.fresh });
        return roster.get(slug) ?? null;
      },
      getBotDefaultModel: async () => null,
      listBots: async () => outage ? [] : [...roster.values()],
    },
  });
  const realTaskStore = await import("../lib/taskStore");
  mock.module("../lib/taskStore", {
    namedExports: {
      ...realTaskStore,
      onAfterTaskWrite: () => () => {},
      getTaskById: async (id: string) => {
        taskReads.push(id);
        return null;
      },
      claimTaskForDispatch: async (id: string) => {
        claims.push(id);
      },
      findTaskBotIds: async () => { throw new Error("task assignments cannot prove an agent backend"); },
      findActiveDispatchTask: async (botId: string) => {
        busyReads.push(botId); return { id: "already-working" };
      },
    },
  });
  const { taskRoutes } = await import("./tasks");
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setRequestUser(c, { id: "operator", email: null, via: "picker" });
    await next();
  });
  app.route("/", taskRoutes);
});

const dispatch = (botId: string) => app.request("/api/tasks/tasks/t1/dispatch", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ botId }),
});

test("inactive, unreadable and unknown bots are refused before the task is read or claimed", async () => {
  for (const botId of ["dormant", "blind", "ghost"]) {
    const res = await dispatch(botId);
    assert.equal(res.status, 400, botId);
    assert.equal((await res.json() as { code?: string }).code, "bot_inactive", botId);
  }
  assert.deepEqual(taskReads, []);
  assert.deepEqual(claims, []);
  assert.ok(lookups.every((lookup) => lookup.fresh === true), "eligibility reads bypass the bot-info cache");
});

test("an active bot passes the gate and reaches the task read", async () => {
  const res = await dispatch("byte");
  assert.equal(res.status, 404);
  assert.deepEqual(taskReads, ["t1"]);
  assert.deepEqual(claims, []);
});

test("cron considers only verified agents, never non-agent fallback assignments", async () => {
  const response = await app.request("/api/tasks/cron/project-manager", { method: "POST" });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json() as { errors: string[] }).errors, []);
  assert.deepEqual(busyReads, ["byte"]);
});

test("a roster outage does not fall back to task assignments", async () => {
  outage = true;
  busyReads.length = 0;
  const response = await app.request("/api/tasks/cron/project-manager", { method: "POST" });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json() as { errors: string[] }).errors, []);
  assert.deepEqual(busyReads, []);
});
