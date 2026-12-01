/**
 * TASK-905: service-authenticated Google Tasks import endpoints for llm-bawt
 * (internal port only). llm-bawt fetches Google pages; BawtHub decides.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import {
  applyRoute, configureSource, deliverPendingDispatches, ingestPage, recordConnection, recordRunFailure, startRun,
  type GoogleTaskItem, type IngestPage, type SourceConfig,
} from "../lib/googleTasksImport";

export const internalGoogleTasksRoutes = new Hono<AppEnv>();

const str = (v: unknown, max = 512) => typeof v === "string" && v.length > 0 && v.length <= max ? v : null;
const int = (v: unknown) => Number.isSafeInteger(v) ? v as number : null;

function kickDispatch(sourceId: string) {
  void deliverPendingDispatches(sourceId).catch((err) =>
    console.error("[google-tasks] dispatch sweep failed:", err instanceof Error ? err.name : "unknown"));
}

internalGoogleTasksRoutes.post("/internal/integrations/google-tasks/connection", async (c) => {
  const body = await c.req.json().catch(() => null) as { subject?: unknown } | null;
  if (!body || (body.subject !== null && !str(body.subject))) return c.json({ error: "subject must be a string or null" }, 400);
  return c.json(await recordConnection(body.subject as string | null));
});

internalGoogleTasksRoutes.get("/internal/integrations/google-tasks/sources", async (c) => {
  const sources = await prisma.googleTasksSource.findMany({ where: { enabled: true },
    select: { id: true, subject: true, tasklistId: true, title: true, mode: true } });
  return c.json({ sources });
});

internalGoogleTasksRoutes.put("/internal/integrations/google-tasks/sources", async (c) => {
  const body = await c.req.json().catch(() => null) as (SourceConfig & { subject?: unknown; tasklistId?: unknown }) | null;
  const subject = str(body?.subject);
  const tasklistId = str(body?.tasklistId);
  if (!body || !subject || !tasklistId) return c.json({ error: "subject and tasklistId are required" }, 400);
  if (body.mode !== undefined && body.mode !== "IMPORT_ONLY" && body.mode !== "DELIVER") return c.json({ error: "Invalid mode" }, 400);
  const { title, enabled, mode, deliveryBotId, userId, projectId } = body;
  const source = await configureSource(subject, tasklistId, { title, enabled, mode, deliveryBotId, userId, projectId });
  return c.json({ id: source.id, generation: source.generation });
});

internalGoogleTasksRoutes.post("/internal/integrations/google-tasks/sources/:id/runs", async (c) => {
  const started = await startRun(c.req.param("id"));
  if (!started.ok) return c.json({ error: started.reason }, started.reason === "not_found" ? 404 : 409);
  kickDispatch(started.fence.sourceId); // recovery sweep for intents left by a crash
  return c.json(started);
});

internalGoogleTasksRoutes.post("/internal/integrations/google-tasks/ingest", async (c) => {
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const page: Partial<IngestPage> = {
    sourceId: str(body?.sourceId) ?? undefined, runId: str(body?.runId) ?? undefined,
    subject: str(body?.subject) ?? undefined,
    connectionGeneration: int(body?.connectionGeneration) ?? undefined,
    sourceGeneration: int(body?.sourceGeneration) ?? undefined,
    nextPageToken: body?.nextPageToken == null ? null : str(body.nextPageToken, 4096) ?? undefined,
    tasks: Array.isArray(body?.tasks) ? body.tasks as GoogleTaskItem[] : undefined,
  };
  if (!page.sourceId || !page.runId || !page.subject || page.connectionGeneration === undefined ||
      page.sourceGeneration === undefined || page.nextPageToken === undefined || !page.tasks || page.tasks.length > 1000) {
    return c.json({ error: "Invalid ingest page" }, 400);
  }
  const result = await ingestPage(page as IngestPage);
  if (!result.ok) return c.json({ error: result.reason }, result.reason === "not_found" ? 404 : 409);
  kickDispatch(page.sourceId); // delivers routed intents and expires unanswered routes
  return c.json(result);
});

// One routing decision per new import; a missing or failed one falls back to the list default.
internalGoogleTasksRoutes.post("/internal/integrations/google-tasks/route", async (c) => {
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const linkId = str(body?.linkId, 64);
  const reason = typeof body?.reason === "string" ? body.reason.slice(0, 500) : "";
  const optional = (v: unknown, max: number) => v == null ? null : str(v, max);
  const botId = optional(body?.botId, 64);
  const project = optional(body?.project, 200);
  if (!linkId || (body?.botId != null && !botId) || (body?.project != null && !project)) {
    return c.json({ error: "Invalid route decision" }, 400);
  }
  const result = await applyRoute(linkId, { botId, project, reason });
  if (!result.applied && result.reason === "not_found") return c.json({ error: "not_found" }, 404);
  const link = await prisma.googleTaskLink.findUnique({ where: { id: linkId }, select: { sourceId: true } });
  if (link) kickDispatch(link.sourceId);
  return c.json(result);
});

internalGoogleTasksRoutes.post("/internal/integrations/google-tasks/sources/:id/failure", async (c) => {
  const body = await c.req.json().catch(() => null) as { runId?: unknown; error?: unknown } | null;
  const runId = str(body?.runId);
  const error = str(body?.error, 64);
  if (!runId || !error || !/^[a-z0-9_]+$/.test(error)) return c.json({ error: "runId and a bounded error code are required" }, 400);
  return c.json({ recorded: await recordRunFailure(c.req.param("id"), runId, error) });
});
