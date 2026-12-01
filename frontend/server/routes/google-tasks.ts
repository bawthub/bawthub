/**
 * TASK-905: browser routes for the Google Tasks panel. Configuration lives in
 * BawtHub; Google reads (task lists) and Sync now go through llm-bawt, which
 * holds the grant. Writes are admin-only, same-origin browser actions.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import { resolveLlmUrl } from "../lib/llmUrl";
import { operatorAuthorization } from "../lib/auth/operatorBearer";
import { contextRequestHost } from "../lib/originRequest";
import { boundUser } from "../lib/identity/requestUser";
import { getBotInfo } from "../lib/botInfo";
import { isWorkEligibleBot } from "@/lib/botTags";
import { configureSource, countImportableExisting, importExisting } from "../lib/googleTasksImport";

export const googleTasksRoutes = new Hono<AppEnv>();

const BASE = "/api/tasks/integrations/google-tasks";
const CONNECTION_ID = "google-tasks";

function sameOrigin(c: import("hono").Context<AppEnv>) {
  const origin = c.req.header("origin");
  try {
    const parsed = new URL(origin || "");
    return parsed.origin === origin && parsed.protocol === "https:" && parsed.host === contextRequestHost(c);
  } catch { return false; }
}

/** Admin bearer for llm-bawt, or a refusal response. Also enforces same-origin for writes. */
function adminWrite(c: import("hono").Context<AppEnv>) {
  if (!sameOrigin(c)) return c.json({ error: "same_origin_required" }, 403);
  return operatorAuthorization(c, "admin");
}

/** Best effort, after commit: other open panels refresh on the existing app stream. */
async function announceChange(auth: string): Promise<void> {
  try {
    await fetch(`${await resolveLlmUrl()}/v1/integrations/google-tasks/changed`, {
      method: "POST", cache: "no-store", headers: { Authorization: auth }, signal: AbortSignal.timeout(5_000),
    });
  } catch { /* the acting panel refetches itself; others reconcile on app:resync */ }
}

interface GoogleList { id: string; title: string }

async function fetchLists(): Promise<{ lists: GoogleList[]; error: string | null }> {
  try {
    const response = await fetch(`${await resolveLlmUrl()}/v1/integrations/google-tasks/lists`, {
      cache: "no-store", signal: AbortSignal.timeout(20_000),
    });
    const body = await response.json().catch(() => ({})) as { lists?: unknown; detail?: unknown };
    if (!response.ok) return { lists: [], error: typeof body.detail === "string" ? body.detail.slice(0, 64) : "google_unavailable" };
    const lists = Array.isArray(body.lists) ? body.lists.filter((l): l is GoogleList =>
      !!l && typeof l.id === "string" && typeof l.title === "string") : [];
    return { lists, error: null };
  } catch { return { lists: [], error: "google_unavailable" }; }
}

googleTasksRoutes.get(BASE, async (c) => {
  const connection = await prisma.googleTasksConnection.findUnique({ where: { id: CONNECTION_ID } });
  const subject = connection?.subject ?? null;
  if (!subject) return c.json({ connected: false, subject: null, lists: [], listsError: null });
  const [google, sources, imported, importable] = await Promise.all([
    fetchLists(),
    prisma.googleTasksSource.findMany({ where: { subject } }),
    prisma.googleTaskLink.groupBy({ by: ["sourceId"], where: { subject, taskId: { not: null } }, _count: { _all: true } }),
    prisma.googleTaskLink.groupBy({ by: ["sourceId"], where: { subject, origin: "BASELINE", taskId: null, googleDeleted: false,
      candidateTitle: { not: null }, NOT: { googleStatus: "completed" } }, _count: { _all: true } }),
  ]);
  const count = (rows: typeof imported, id: string) => rows.find((r) => r.sourceId === id)?._count._all ?? 0;
  const byList = new Map(sources.map((s) => [s.tasklistId, s]));
  // Google's lists first (current titles), then configured lists Google no longer reports.
  const ids = [...google.lists.map((l) => l.id), ...sources.filter((s) => !google.lists.some((l) => l.id === s.tasklistId)).map((s) => s.tasklistId)];
  const lists = ids.map((tasklistId) => {
    const source = byList.get(tasklistId);
    const title = google.lists.find((l) => l.id === tasklistId)?.title ?? source?.title ?? tasklistId;
    return {
      tasklistId, title, missing: !google.error && !google.lists.some((l) => l.id === tasklistId),
      source: source ? {
        id: source.id, enabled: source.enabled, mode: source.mode, deliveryBotId: source.deliveryBotId,
        projectId: source.projectId, baselined: !!source.baselineAt, running: !!source.runId && !!source.runLeaseUntil && source.runLeaseUntil > new Date(),
        lastRunAt: source.lastRunAt?.toISOString() ?? null, lastRunResult: source.lastRunResult,
        imported: count(imported, source.id), importable: count(importable, source.id),
      } : null,
    };
  });
  return c.json({ connected: true, subject, lists, listsError: google.error });
});

googleTasksRoutes.put(`${BASE}/lists/:tasklistId`, async (c) => {
  const auth = adminWrite(c);
  if (auth instanceof Response) return auth;
  const userId = boundUser(c);
  if (userId instanceof Response) return userId;
  const connection = await prisma.googleTasksConnection.findUnique({ where: { id: CONNECTION_ID } });
  if (!connection?.subject) return c.json({ error: "not_connected" }, 409);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const tasklistId = c.req.param("tasklistId");
  if (!body || !tasklistId || tasklistId.length > 512) return c.json({ error: "invalid_field" }, 400);
  const { enabled, mode, deliveryBotId, projectId, title } = body;
  if (enabled !== undefined && typeof enabled !== "boolean") return c.json({ error: "invalid_field" }, 400);
  if (mode !== undefined && mode !== "IMPORT_ONLY" && mode !== "DELIVER") return c.json({ error: "invalid_field" }, 400);
  if (deliveryBotId !== undefined && deliveryBotId !== null && (typeof deliveryBotId !== "string" || deliveryBotId.length > 128)) return c.json({ error: "invalid_field" }, 400);
  if (projectId !== undefined && projectId !== null && (typeof projectId !== "string" || projectId.length > 64)) return c.json({ error: "invalid_field" }, 400);
  if (title !== undefined && (typeof title !== "string" || title.length > 1024)) return c.json({ error: "invalid_field" }, 400);
  if (typeof deliveryBotId === "string" && !isWorkEligibleBot(await getBotInfo(deliveryBotId, { fresh: true }).catch(() => null))) {
    return c.json({ error: "bot_not_eligible" }, 400);
  }
  if (typeof projectId === "string" && !await prisma.agentProject.findUnique({ where: { id: projectId }, select: { id: true } })) {
    return c.json({ error: "invalid_field" }, 400);
  }
  const source = await configureSource(connection.subject, tasklistId, {
    enabled: enabled as boolean | undefined, mode: mode as "IMPORT_ONLY" | "DELIVER" | undefined,
    deliveryBotId: deliveryBotId as string | null | undefined, projectId: projectId as string | null | undefined,
    title: title as string | undefined,
    // Delivery dispatches as the person who configured it.
    ...(mode === "DELIVER" || typeof deliveryBotId === "string" ? { userId } : {}),
  });
  await announceChange(auth);
  return c.json({ id: source.id });
});

googleTasksRoutes.get(`${BASE}/sources/:id/import-existing`, async (c) =>
  c.json({ count: await countImportableExisting(c.req.param("id")) }));

googleTasksRoutes.post(`${BASE}/sources/:id/import-existing`, async (c) => {
  const auth = adminWrite(c);
  if (auth instanceof Response) return auth;
  const result = await importExisting(c.req.param("id"));
  if (!result.ok) return c.json({ error: result.reason }, result.reason === "not_found" ? 404 : 409);
  await announceChange(auth);
  return c.json(result);
});

googleTasksRoutes.post(`${BASE}/sync`, async (c) => {
  const auth = adminWrite(c);
  if (auth instanceof Response) return auth;
  try {
    const response = await fetch(`${await resolveLlmUrl()}/v1/integrations/google-tasks/sync`, {
      method: "POST", cache: "no-store", headers: { Authorization: auth }, signal: AbortSignal.timeout(120_000),
    });
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) return c.json({ error: typeof body.detail === "string" ? body.detail.slice(0, 64) : "sync_failed" }, 502);
    return c.json(body);
  } catch { return c.json({ error: "sync_failed" }, 502); }
});
