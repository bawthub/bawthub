/**
 * TASK-905: Google Tasks import, BawtHub side.
 *
 * llm-bawt only fetches Google pages. Every durable decision is made here, one
 * transaction per page under the source row lock:
 * - fencing: a run captures (subject, connection generation, source generation)
 *   and its run id; a page is refused unless all still match;
 * - baseline: the first run after enable/reconnect records every task it sees
 *   as BASELINE (no BawtHub task, never dispatched);
 * - a new task, its link and its dispatch intent commit together;
 * - BawtHub local edits win over Google edits (conditional update);
 * - the watermark advances to the run start (minus skew) only on the last page.
 * Dispatch happens after commit with the link's stored trigger UUID; an
 * unknown outcome is reconciled by lookup, never sent again.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { TaskUpdateHandler, type TaskWriteContext } from "./taskWrites/handler";
import { dispatchTaskToLlmBawt, type DispatchTaskOutcome } from "./taskDispatchService";
import { reconcileTaskDispatchDelivery, recordQueuedTaskDispatch } from "./taskDispatchDelivery";
import { getBotInfo } from "./botInfo";
import { isWorkEligibleBot } from "@/lib/botTags";

const ACTOR = { actorType: "system", actorId: "google-tasks" } as const;
const CONNECTION_ID = "google-tasks";
export const WATERMARK_SKEW_MS = 60_000;
export const RUN_LEASE_MS = 10 * 60_000;
const TX = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30_000 } as const;

export interface GoogleTaskItem {
  id: string;
  /** Google subtask: the parent task's id. Subtasks become steps of the parent's card. */
  parent?: string | null;
  title?: string | null;
  notes?: string | null;
  status?: string | null; // needsAction | completed
  updated?: string | null;
  due?: string | null;
  deleted?: boolean | null;
  hidden?: boolean | null;
  webViewLink?: string | null;
  selfLink?: string | null;
}

export interface RunFence {
  sourceId: string;
  runId: string;
  subject: string;
  connectionGeneration: number;
  sourceGeneration: number;
}

export interface IngestPage extends RunFence {
  tasks: GoogleTaskItem[];
  /** Google's token for the next page; null/absent on the final page. */
  nextPageToken?: string | null;
}

export type IngestResult =
  | { ok: true; final: boolean; created: number; baselined: number; updated: number; conflicts: number;
      toRoute: RouteRequest[]; projects?: string[] }
  | { ok: false; reason: "stale" | "not_found" };

/** A new import awaiting one utility-model routing decision from llm-bawt. */
export interface RouteRequest { linkId: string; title: string; notes: string }

/** llm-bawt's routing decision; null bot/project means the list's default. */
export interface RouteDecision { botId?: string | null; project?: string | null; reason: string }

/** A route that never arrives falls back to the list's default after this long. */
export const ROUTE_TIMEOUT_MS = 5 * 60_000;

// ── Connection and source configuration ───────────────────────────────

/** Connect, disconnect (subject null) or account change. Every source re-baselines. */
export async function recordConnection(subject: string | null) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.googleTasksConnection.upsert({
      where: { id: CONNECTION_ID },
      create: { id: CONNECTION_ID, subject, generation: 1 },
      update: { subject, generation: { increment: 1 } },
    });
    await tx.googleTasksSource.updateMany({ data: {
      generation: { increment: 1 }, baselineAt: null, watermark: null,
      runId: null, runLeaseUntil: null, runStartedAt: null, pageCursor: null,
    } });
    return { subject: row.subject, generation: row.generation };
  });
}

export interface SourceConfig {
  title?: string;
  enabled?: boolean;
  mode?: "IMPORT_ONLY" | "DELIVER";
  deliveryBotId?: string | null;
  userId?: string | null;
  projectId?: string | null;
}

/**
 * Create or edit a source. Every edit bumps the generation (fencing any run in
 * flight); enabling or re-enabling restarts the baseline.
 */
export async function configureSource(subject: string, tasklistId: string, config: SourceConfig) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.googleTasksSource.findUnique({ where: { subject_tasklistId: { subject, tasklistId } } });
    const reEnable = config.enabled === true && !existing?.enabled;
    const reset = reEnable || config.enabled === false
      ? { baselineAt: null, watermark: null, runId: null, runLeaseUntil: null, runStartedAt: null, pageCursor: null }
      : { runId: null, runLeaseUntil: null, runStartedAt: null, pageCursor: null };
    const data = {
      ...(config.title !== undefined ? { title: config.title } : {}),
      ...(config.enabled !== undefined ? { enabled: config.enabled } : {}),
      ...(config.mode !== undefined ? { mode: config.mode } : {}),
      ...(config.deliveryBotId !== undefined ? { deliveryBotId: config.deliveryBotId } : {}),
      ...(config.userId !== undefined ? { userId: config.userId } : {}),
      ...(config.projectId !== undefined ? { projectId: config.projectId } : {}),
    };
    if (!existing) return tx.googleTasksSource.create({ data: { subject, tasklistId, ...data, ...reset } });
    return tx.googleTasksSource.update({ where: { id: existing.id }, data: { ...data, ...reset, generation: { increment: 1 } } });
  });
}

// ── Runs ──────────────────────────────────────────────────────────────

export type RunStart =
  | { ok: true; fence: RunFence; baseline: boolean; updatedMin: string | null; pageToken: string | null }
  | { ok: false; reason: "not_connected" | "disabled" | "busy" | "not_found" };

/**
 * Take the per-source run lease (manual and scheduled sync share it). A run
 * interrupted mid-pagination resumes from its stored cursor with its original
 * start time, so the watermark it eventually writes still covers every edit.
 */
export async function startRun(sourceId: string, now = new Date()): Promise<RunStart> {
  return prisma.$transaction(async (tx) => {
    const [source] = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "GoogleTasksSource" WHERE "id" = ${sourceId} FOR UPDATE`;
    if (!source) return { ok: false, reason: "not_found" } as const;
    const row = await tx.googleTasksSource.findUniqueOrThrow({ where: { id: sourceId } });
    const connection = await tx.googleTasksConnection.findUnique({ where: { id: CONNECTION_ID } });
    if (!connection?.subject || connection.subject !== row.subject) return { ok: false, reason: "not_connected" } as const;
    if (!row.enabled) return { ok: false, reason: "disabled" } as const;
    if (row.runId && row.runLeaseUntil && row.runLeaseUntil > now) return { ok: false, reason: "busy" } as const;
    const resume = !!row.pageCursor && !!row.runStartedAt;
    const baseline = resume ? row.runBaseline : !row.baselineAt;
    const runId = randomUUID();
    await tx.googleTasksSource.update({ where: { id: sourceId }, data: {
      runId, runLeaseUntil: new Date(now.getTime() + RUN_LEASE_MS),
      runStartedAt: resume ? row.runStartedAt : now, runBaseline: baseline,
    } });
    return { ok: true, baseline,
      fence: { sourceId, runId, subject: row.subject, connectionGeneration: connection.generation, sourceGeneration: row.generation },
      updatedMin: baseline || !row.watermark ? null : row.watermark.toISOString(),
      pageToken: resume ? row.pageCursor : null } as const;
  });
}

/** A run that stopped on an error records a bounded code; the run lease is released. */
export async function recordRunFailure(sourceId: string, runId: string, code: string, now = new Date()) {
  const { count } = await prisma.googleTasksSource.updateMany({ where: { id: sourceId, runId },
    data: { lastRunAt: now, lastRunResult: code.slice(0, 64), runLeaseUntil: now } });
  return count > 0;
}

// ── Import existing ───────────────────────────────────────────────────

const importableBaseline = (sourceId: string) => ({
  sourceId, origin: "BASELINE", taskId: null, googleDeleted: false, parentGoogleTaskId: null,
  candidateTitle: { not: null }, NOT: { googleStatus: "completed" },
}) satisfies Prisma.GoogleTaskLinkWhereInput;

/** Open baselined tasks that "Import existing" would create. */
export function countImportableExisting(sourceId: string) {
  return prisma.googleTaskLink.count({ where: importableBaseline(sourceId) });
}

/**
 * Create BawtHub tasks for open baselined Google tasks. Import only: baseline
 * links stay BASELINE, so they are never dispatched to a bot.
 */
export async function importExisting(sourceId: string, limit = 500) {
  return TaskUpdateHandler.run(ACTOR, async (ctx) => {
    const { tx } = ctx;
    const [locked] = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "GoogleTasksSource" WHERE "id" = ${sourceId} FOR UPDATE`;
    if (!locked) return { ok: false, reason: "not_found" } as const;
    await ctx.lockFocus();
    const source = await tx.googleTasksSource.findUniqueOrThrow({ where: { id: sourceId } });
    const connection = await tx.googleTasksConnection.findUnique({ where: { id: CONNECTION_ID } });
    if (!connection?.subject || connection.subject !== source.subject) return { ok: false, reason: "not_connected" } as const;
    const links = await tx.googleTaskLink.findMany({ where: importableBaseline(sourceId), orderBy: { createdAt: "asc" }, take: limit });
    for (const link of links) {
      const title = link.candidateTitle!;
      const description = link.candidateDescription ?? "";
      const task = await ctx.createTask({
        title, description, status: "QUEUED", planned: false, agentBotId: null, projectId: source.projectId ?? null,
        createdMeta: { source: "google-tasks", tasklistId: source.tasklistId, googleTaskId: link.googleTaskId, importedExisting: true },
      });
      await tx.googleTaskLink.update({ where: { id: link.id }, data: {
        taskId: task.id, lastAppliedTitle: title, lastAppliedDescription: description, candidateTitle: null, candidateDescription: null,
      } });
    }
    // Waiting subtasks join any parent that now has a card, including one imported in an earlier run.
    // Joined so only parents that have a card are selected: parents without one never crowd out the batch.
    const parents = await tx.$queryRaw<Array<{ googleTaskId: string; taskId: string }>>`
      SELECT DISTINCT p."googleTaskId", p."taskId" FROM "GoogleTaskLink" c
      JOIN "GoogleTaskLink" p ON p."subject" = c."subject" AND p."tasklistId" = c."tasklistId" AND p."googleTaskId" = c."parentGoogleTaskId"
      WHERE c."sourceId" = ${sourceId} AND c."stepId" IS NULL AND NOT c."googleDeleted" AND c."candidateTitle" IS NOT NULL
        AND p."taskId" IS NOT NULL`;
    for (const parent of parents) {
      await attachWaitingChildren(ctx, { subject: source.subject, tasklistId: source.tasklistId, googleTaskId: parent.googleTaskId }, parent.taskId);
    }
    return { ok: true, created: links.length } as const;
  }, TX);
}

// ── Ingest ────────────────────────────────────────────────────────────

const clip = (value: string, max: number) => value.length > max ? value.slice(0, max) : value;

export function googleTaskTitle(item: GoogleTaskItem): string {
  return clip((item.title ?? "").trim() || "(untitled Google task)", 1024);
}

export function googleTaskDescription(item: GoogleTaskItem, listTitle: string): string {
  const lines: string[] = [];
  const notes = (item.notes ?? "").trim();
  if (notes) lines.push(notes, "");
  if (item.due) lines.push(`Due: ${item.due.slice(0, 10)}`);
  lines.push(`Imported from Google Tasks${listTitle ? ` list: ${listTitle}` : ""}`);
  const link = item.webViewLink || item.selfLink;
  if (link) lines.push(`Source: ${link}`);
  return clip(lines.join("\n"), 20_000);
}

const isCompleted = (item: GoogleTaskItem) => item.status === "completed";

/** One page, one transaction. Refuses (changes nothing) when the run is stale. */
export async function ingestPage(page: IngestPage, now = new Date()): Promise<IngestResult> {
  return TaskUpdateHandler.run(ACTOR, async (ctx) => {
    const { tx } = ctx;
    const [locked] = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "GoogleTasksSource" WHERE "id" = ${page.sourceId} FOR UPDATE`;
    if (!locked) return { ok: false, reason: "not_found" } as const;
    // Shared multi-task lock order: focus lock before any AgentTask row lock (taskWrites/handler.ts).
    await ctx.lockFocus();
    const source = await tx.googleTasksSource.findUniqueOrThrow({ where: { id: page.sourceId } });
    const connection = await tx.googleTasksConnection.findUnique({ where: { id: CONNECTION_ID } });
    if (!connection || connection.subject !== page.subject || connection.generation !== page.connectionGeneration ||
        source.subject !== page.subject || source.generation !== page.sourceGeneration ||
        !source.enabled || source.runId !== page.runId) {
      return { ok: false, reason: "stale" } as const;
    }
    const counts = { created: 0, baselined: 0, updated: 0, conflicts: 0 };
    const toRoute: RouteRequest[] = [];
    // Routing may name a bot even when the list has no default, so delivery needs only the mode and a user.
    const deliver = source.mode === "DELIVER" && !!source.userId;
    // Parents first, so a subtask on the same page finds its parent's card.
    const ordered = [...page.tasks].sort((a, b) => Number(!!a?.parent) - Number(!!b?.parent));
    for (const item of ordered) {
      if (!item || typeof item.id !== "string" || !item.id) continue;
      const result = await applyItem(ctx, source, item, { baseline: source.runBaseline, deliver });
      if (result === "created_routing") counts.created++;
      if (result === "baselined") counts.baselined++;
      if (result === "updated" || result === "step") counts.updated++;
      if (result === "conflict") counts.conflicts++;
      if (result === "created_routing") {
        toRoute.push({ linkId: await linkId(tx, source, item.id), title: googleTaskTitle(item), notes: clip((item.notes ?? "").trim(), 2000) });
      }
    }
    const final = !page.nextPageToken;
    if (final) {
      const start = source.runStartedAt ?? now;
      await tx.googleTasksSource.update({ where: { id: source.id }, data: {
        watermark: new Date(start.getTime() - WATERMARK_SKEW_MS),
        ...(source.runBaseline ? { baselineAt: start } : {}),
        lastRunAt: now, lastRunResult: "ok",
        runId: null, runLeaseUntil: null, runStartedAt: null, runBaseline: false, pageCursor: null,
      } });
    } else {
      await tx.googleTasksSource.update({ where: { id: source.id }, data: {
        pageCursor: page.nextPageToken, runLeaseUntil: new Date(now.getTime() + RUN_LEASE_MS),
      } });
    }
    const projects = toRoute.length
      ? (await tx.agentProject.findMany({ select: { name: true }, orderBy: { name: "asc" }, take: 200 })).map((p) => p.name)
      : undefined;
    return { ok: true, final, ...counts, toRoute, ...(projects ? { projects } : {}) } as const;
  }, TX);
}

async function linkId(tx: Prisma.TransactionClient, source: { subject: string; tasklistId: string }, googleTaskId: string) {
  const row = await tx.googleTaskLink.findUniqueOrThrow({
    where: { subject_tasklistId_googleTaskId: { subject: source.subject, tasklistId: source.tasklistId, googleTaskId } },
    select: { id: true },
  });
  return row.id;
}

type SourceRow = Awaited<ReturnType<typeof prisma.googleTasksSource.findUniqueOrThrow>>;
type ApplyResult = "baselined" | "created_routing" | "step" | "skipped" | "updated" | "conflict" | "unchanged";

async function applyItem(ctx: TaskWriteContext, source: SourceRow, item: GoogleTaskItem,
  opts: { baseline: boolean; deliver: boolean }): Promise<ApplyResult> {
  const { tx } = ctx;
  const key = { subject: source.subject, tasklistId: source.tasklistId, googleTaskId: item.id };
  const link = await tx.googleTaskLink.findUnique({ where: { subject_tasklistId_googleTaskId: key } });
  const google = { googleUpdated: item.updated ?? null, googleStatus: item.status ?? null, googleDeleted: !!item.deleted };

  const parentGoogleTaskId = typeof item.parent === "string" && item.parent ? item.parent : null;
  if (!link && parentGoogleTaskId) return applyNewSubtask(ctx, source, item, parentGoogleTaskId, opts.baseline);
  if (link?.stepId) return applyStepUpdate(ctx, link, item);
  if (link?.parentGoogleTaskId) return applyWaitingSubtask(ctx, link, item);

  if (!link) {
    if (opts.baseline) {
      // The Google content is kept as a candidate so "Import existing" can create the task later.
      await tx.googleTaskLink.create({ data: { ...key, sourceId: source.id, origin: "BASELINE", ...google,
        candidateTitle: googleTaskTitle(item), candidateDescription: googleTaskDescription(item, source.title) } });
      return "baselined";
    }
    // A task first seen already finished or deleted is recorded, not imported.
    if (item.deleted || isCompleted(item)) {
      await tx.googleTaskLink.create({ data: { ...key, sourceId: source.id, origin: "NEW", ...google } });
      return "skipped";
    }
    const title = googleTaskTitle(item);
    const description = googleTaskDescription(item, source.title);
    const task = await ctx.createTask({
      title, description, status: "QUEUED", planned: false, agentBotId: null,
      projectId: source.projectId ?? null,
      createdMeta: { source: "google-tasks", tasklistId: source.tasklistId, googleTaskId: item.id },
    });
    // Delivery is held (ROUTING) until the routing decision or its timeout.
    const intent = opts.deliver
      ? { dispatchState: "ROUTING", dispatchBotId: source.deliveryBotId, dispatchGeneration: source.generation, triggerId: randomUUID() }
      : {};
    await tx.googleTaskLink.create({ data: {
      ...key, sourceId: source.id, origin: "NEW", taskId: task.id, ...google,
      lastAppliedTitle: title, lastAppliedDescription: description, ...intent,
      routeState: "PENDING", routeRequestedAt: new Date(), rawTitle: title,
    } });
    await attachWaitingChildren(ctx, key, task.id);
    return "created_routing";
  }

  // Same Google revision: nothing to do (a resumed or overlapping page).
  if (link.googleUpdated && link.googleUpdated === item.updated) return "unchanged";
  if (!link.taskId) {
    // BASELINE or skipped: recorded only, never imported or dispatched. Keep the candidate current.
    await tx.googleTaskLink.update({ where: { id: link.id }, data: { ...google,
      ...(link.origin === "BASELINE" ? { candidateTitle: googleTaskTitle(item), candidateDescription: googleTaskDescription(item, source.title) } : {}) } });
    return "unchanged";
  }
  await tx.googleTaskLink.update({ where: { id: link.id }, data: google }); // BASELINE or skipped: recorded only, never imported or dispatched.

  const taskId = link.taskId;
  const notes: string[] = [];
  const noteKeys = new Set(link.noteKeys);
  const note = async (kind: string, text: string) => {
    const k = `${kind}:${item.updated ?? ""}`;
    if (noteKeys.has(k)) return;
    noteKeys.add(k);
    notes.push(k);
    await ctx.record({ type: "task.google_tasks_event", taskId, meta: { kind, googleTaskId: item.id, googleUpdated: item.updated ?? null, text } });
  };

  if (item.deleted && !link.googleDeleted) await note("deleted", "Deleted in Google Tasks");
  else if (!item.deleted && isCompleted(item) && link.googleStatus !== "completed") await note("completed", "Completed in Google Tasks");
  else if (!item.deleted && !isCompleted(item) && link.googleStatus === "completed") await note("reopened", "Reopened in Google Tasks");

  let result: ApplyResult = "unchanged";
  if (!item.deleted) {
    const title = googleTaskTitle(item);
    const description = googleTaskDescription(item, source.title);
    if (title !== link.lastAppliedTitle || description !== link.lastAppliedDescription) {
      // Local edits win: apply only while the task still holds what we last wrote.
      const [row] = await tx.$queryRaw<Array<{ title: string; description: string | null }>>`
        SELECT "title", "description" FROM "AgentTask" WHERE "id" = ${taskId} FOR UPDATE`;
      if (row && row.title === link.lastAppliedTitle && (row.description ?? null) === (link.lastAppliedDescription ?? null)) {
        await ctx.patchTask({ taskId, fields: { title, description } });
        await tx.googleTaskLink.update({ where: { id: link.id }, data: {
          lastAppliedTitle: title, lastAppliedDescription: description, candidateTitle: null, candidateDescription: null,
        } });
        result = "updated";
      } else {
        await tx.googleTaskLink.update({ where: { id: link.id }, data: { candidateTitle: title, candidateDescription: description } });
        await note("conflict", "Changed in Google Tasks; local edits kept");
        result = "conflict";
      }
    }
  }
  if (notes.length) await tx.googleTaskLink.update({ where: { id: link.id }, data: { noteKeys: [...noteKeys] } });
  return result;
}

// ── Subtasks ──────────────────────────────────────────────────────────

type LinkRow = Awaited<ReturnType<typeof prisma.googleTaskLink.findUniqueOrThrow>>;
const stepStatus = (item: GoogleTaskItem) => item.deleted ? "SKIPPED" : isCompleted(item) ? "COMPLETED" : "PENDING";

/** A Google subtask is a step of its parent's card, never a card of its own. */
async function applyNewSubtask(ctx: TaskWriteContext, source: SourceRow, item: GoogleTaskItem,
  parentGoogleTaskId: string, baseline: boolean): Promise<ApplyResult> {
  const { tx } = ctx;
  const key = { subject: source.subject, tasklistId: source.tasklistId, googleTaskId: item.id };
  const google = { googleUpdated: item.updated ?? null, googleStatus: item.status ?? null, googleDeleted: !!item.deleted };
  const title = googleTaskTitle(item);
  if (baseline) {
    await tx.googleTaskLink.create({ data: { ...key, sourceId: source.id, origin: "BASELINE", parentGoogleTaskId, ...google, candidateTitle: title } });
    return "baselined";
  }
  const parent = await tx.googleTaskLink.findUnique({
    where: { subject_tasklistId_googleTaskId: { ...key, googleTaskId: parentGoogleTaskId } }, select: { taskId: true } });
  // A parent that was never imported (baselined, finished or unseen) gets no card for its child either.
  if (!parent?.taskId || item.deleted) {
    // Kept as a candidate: it becomes a step if its parent gets a card later (next page or Import existing).
    await tx.googleTaskLink.create({ data: { ...key, sourceId: source.id, origin: "NEW", parentGoogleTaskId, ...google,
      candidateTitle: item.deleted ? null : title } });
    return "skipped";
  }
  const [step] = await ctx.createSteps(parent.taskId, [{ title, status: stepStatus(item) }]);
  await tx.googleTaskLink.create({ data: { ...key, sourceId: source.id, origin: "NEW", parentGoogleTaskId, ...google,
    stepId: step.id, lastAppliedTitle: title } });
  return "step";
}

/** Keep an imported subtask's step in line with Google: title (unless edited here) and done/reopened/deleted. */
async function applyStepUpdate(ctx: TaskWriteContext, link: LinkRow, item: GoogleTaskItem): Promise<ApplyResult> {
  const { tx } = ctx;
  if (link.googleUpdated && link.googleUpdated === item.updated) return "unchanged";
  await tx.googleTaskLink.update({ where: { id: link.id }, data: {
    googleUpdated: item.updated ?? null, googleStatus: item.status ?? null, googleDeleted: !!item.deleted } });
  // Locked before comparing, so a local rename committed meanwhile is seen and kept (same lock updateStep takes).
  const [step] = await tx.$queryRaw<Array<{ taskId: string; title: string; status: string }>>`
    SELECT "taskId", "title", "status" FROM "AgentStep" WHERE "id" = ${link.stepId!} FOR UPDATE`;
  if (!step) return "unchanged"; // deleted here: local wins
  const fields: { title?: string; status?: string } = {};
  const title = googleTaskTitle(item);
  if (!item.deleted && title !== link.lastAppliedTitle && step.title === link.lastAppliedTitle) fields.title = title;
  // Status follows only an actual Google completion, reopen or deletion, never an unrelated edit.
  const status = stepStatus(item);
  const before = link.googleDeleted ? "SKIPPED" : link.googleStatus === "completed" ? "COMPLETED" : "PENDING";
  if (status !== before && status !== step.status) fields.status = status;
  if (!Object.keys(fields).length) return "unchanged";
  await ctx.updateStep(step.taskId, link.stepId!, fields);
  if (fields.title) await tx.googleTaskLink.update({ where: { id: link.id }, data: { lastAppliedTitle: title } });
  return "updated";
}

/** An unattached subtask seen again: keep its candidate current and attach it once its parent has a card. */
async function applyWaitingSubtask(ctx: TaskWriteContext, link: LinkRow, item: GoogleTaskItem): Promise<ApplyResult> {
  const { tx } = ctx;
  if (link.googleUpdated && link.googleUpdated === item.updated && link.origin === "BASELINE") return "unchanged";
  await tx.googleTaskLink.update({ where: { id: link.id }, data: {
    googleUpdated: item.updated ?? null, googleStatus: item.status ?? null, googleDeleted: !!item.deleted,
    candidateTitle: item.deleted ? null : googleTaskTitle(item) } });
  if (link.origin === "BASELINE") return "unchanged"; // joins only through Import existing
  const parent = await tx.googleTaskLink.findUnique({ where: { subject_tasklistId_googleTaskId: {
    subject: link.subject, tasklistId: link.tasklistId, googleTaskId: link.parentGoogleTaskId! } }, select: { taskId: true } });
  if (!parent?.taskId) return "unchanged";
  return await attachWaitingChildren(ctx, link, parent.taskId, link.googleTaskId) ? "step" : "unchanged";
}

/**
 * Turn a parent's waiting subtasks (read before it had a card) into steps of
 * its card. Deleted ones and ones already attached are left alone. Returns the
 * number attached.
 */
async function attachWaitingChildren(ctx: TaskWriteContext, parent: { subject: string; tasklistId: string; googleTaskId: string },
  taskId: string, onlyChild?: string): Promise<number> {
  const { tx } = ctx;
  const children = onlyChild
    ? await tx.googleTaskLink.findMany({ where: { subject: parent.subject, tasklistId: parent.tasklistId, googleTaskId: onlyChild,
      stepId: null, googleDeleted: false, candidateTitle: { not: null } } })
    : await tx.googleTaskLink.findMany({ where: { subject: parent.subject, tasklistId: parent.tasklistId,
      parentGoogleTaskId: parent.googleTaskId, stepId: null, googleDeleted: false, candidateTitle: { not: null } },
    orderBy: { createdAt: "asc" }, take: 500 });
  for (const child of children) {
    const [step] = await ctx.createSteps(taskId, [{ title: child.candidateTitle!, status: child.googleStatus === "completed" ? "COMPLETED" : "PENDING" }]);
    await tx.googleTaskLink.update({ where: { id: child.id }, data: {
      stepId: step.id, lastAppliedTitle: child.candidateTitle, candidateTitle: null, candidateDescription: null } });
  }
  return children.length;
}

// ── Routing ───────────────────────────────────────────────────────────

/**
 * Apply llm-bawt's one routing decision to a new import, or the list default
 * (decision null, e.g. timed out). Only the first answer counts; a bot that
 * can't take work, or an unknown project, falls back to the default. An answer
 * arriving after ROUTE_TIMEOUT_MS is judged under the lock and counts as the
 * default, so a late answer never moves a task after its deadline.
 */
export async function applyRoute(linkId: string, answer: RouteDecision | null,
  deps: Pick<DispatchDeps, "botEligible"> & { now?: number } = {}) {
  let decision = answer;
  const botId = decision?.botId?.trim() || null;
  const eligible = !!botId && await (deps.botEligible ?? defaultBotEligible)(botId).catch(() => false);
  return TaskUpdateHandler.run(ACTOR, async (ctx) => {
    const { tx } = ctx;
    const preview = await tx.googleTaskLink.findUnique({ where: { id: linkId }, select: { sourceId: true } });
    if (!preview) return { applied: false, reason: "not_found" } as const;
    await tx.$queryRaw`SELECT "id" FROM "GoogleTasksSource" WHERE "id" = ${preview.sourceId} FOR UPDATE`;
    await ctx.lockFocus();
    const link = await tx.googleTaskLink.findUniqueOrThrow({ where: { id: linkId } });
    if (link.routeState !== "PENDING" || !link.taskId) return { applied: false, reason: "already_routed" } as const;
    const late = !!link.routeRequestedAt && (deps.now ?? Date.now()) - link.routeRequestedAt.getTime() >= ROUTE_TIMEOUT_MS;
    if (late) decision = { reason: decision?.reason && (decision.botId || decision.project)
      ? "Routing answered after the deadline; used the list's default" : decision?.reason ?? "Routing timed out; used the list's default" };
    const project = decision?.project
      ? await tx.agentProject.findFirst({ where: { name: { equals: decision.project.trim(), mode: "insensitive" } }, select: { id: true, name: true } })
      : null;
    const useBot = eligible && !late;
    const routed = useBot || !!project;
    // Routing never rewrites the task's text; it only picks a destination.
    const fields: Record<string, unknown> = {};
    if (project) fields.projectId = project.id;
    if (Object.keys(fields).length) await ctx.patchTask({ taskId: link.taskId, fields });
    const reason = clip((decision?.reason ?? "").trim() || "Routing unavailable; used the list's default", 500);
    const where = useBot ? `routed to ${botId}` : "kept the list's default bot";
    await ctx.record({ type: "task.google_tasks_event", taskId: link.taskId, meta: {
      kind: "routed", googleTaskId: link.googleTaskId, rawTitle: link.rawTitle, botId: useBot ? botId : null,
      project: project?.name ?? null, text: `Spoken/typed as “${link.rawTitle ?? ""}”; ${where}${project ? `, project ${project.name}` : ""}. ${reason}`,
    } });
    const dispatchBotId = useBot ? botId : link.dispatchBotId;
    await tx.googleTaskLink.update({ where: { id: linkId }, data: {
      routeState: routed ? "ROUTED" : "DEFAULT", routeReason: reason,
      ...(link.dispatchState === "ROUTING" ? { dispatchState: dispatchBotId ? "PENDING" : "SKIPPED", dispatchBotId } : {}),
    } });
    return { applied: true, botId: useBot ? botId : null, project: project?.name ?? null } as const;
  }, TX);
}

/**
 * Routes that never came back fall back to the list default (never block
 * delivery). The sweep runs on every sync call (run start, ingest, route), so
 * with the 10-minute sync an unanswered route settles within one interval of
 * its deadline; a late answer is refused by applyRoute in the meantime.
 */
async function expireRoutes(sourceId: string | undefined, now = Date.now()) {
  const stale = await prisma.googleTaskLink.findMany({
    where: { ...(sourceId ? { sourceId } : {}), routeState: "PENDING", routeRequestedAt: { lt: new Date(now - ROUTE_TIMEOUT_MS) } },
    select: { id: true }, take: 100,
  });
  for (const { id } of stale) await applyRoute(id, { reason: "Routing timed out; used the list's default" });
}

// ── Dispatch ──────────────────────────────────────────────────────────

export interface DispatchDeps {
  dispatch?: typeof dispatchTaskToLlmBawt;
  reconcile?: typeof reconcileTaskDispatchDelivery;
  botEligible?: (botId: string) => Promise<boolean>;
  fallbackOrigin?: string;
}

const defaultBotEligible = async (botId: string) => isWorkEligibleBot(await getBotInfo(botId, { fresh: true }));

/**
 * Deliver committed PENDING intents and settle CLAIMED ones. Idempotent and
 * safe to run concurrently: each step is decided under the source row lock.
 */
export async function deliverPendingDispatches(sourceId?: string, deps: DispatchDeps = {}) {
  await expireRoutes(sourceId);
  const links = await prisma.googleTaskLink.findMany({
    where: { ...(sourceId ? { sourceId } : {}), dispatchState: { in: ["PENDING", "CLAIMED"] } },
    select: { id: true, dispatchState: true },
    orderBy: { createdAt: "asc" },
  });
  const results: Array<{ linkId: string; state: string }> = [];
  for (const link of links) {
    const state = link.dispatchState === "CLAIMED" ? await settleClaimed(link.id, deps) : await deliverLink(link.id, deps);
    results.push({ linkId: link.id, state });
  }
  return results;
}

async function settleClaimed(linkId: string, deps: DispatchDeps): Promise<string> {
  const link = await prisma.googleTaskLink.findUnique({ where: { id: linkId } });
  if (!link?.taskId || !link.triggerId || link.dispatchState !== "CLAIMED") return link?.dispatchState ?? "missing";
  // Lookup only: the receipt (or recovered admission) proves the send; absence leaves it CLAIMED.
  const receipt = await (deps.reconcile ?? reconcileTaskDispatchDelivery)(link.taskId);
  const task = await prisma.agentTask.findUnique({ where: { id: link.taskId }, select: { dispatchClaimId: true, status: true } });
  const proved = receipt?.triggerMessageId === link.triggerId;
  const released = !!task && task.dispatchClaimId !== link.triggerId;
  if (!proved && !released) return "CLAIMED";
  await prisma.googleTaskLink.updateMany({ where: { id: linkId, dispatchState: "CLAIMED" }, data: { dispatchState: "SENT" } });
  return "SENT";
}

async function deliverLink(linkId: string, deps: DispatchDeps): Promise<string> {
  const preview = await prisma.googleTaskLink.findUnique({ where: { id: linkId }, select: { dispatchBotId: true } });
  const eligible = !!preview?.dispatchBotId && await (deps.botEligible ?? defaultBotEligible)(preview.dispatchBotId).catch(() => false);
  const claim = await TaskUpdateHandler.run(ACTOR, async (ctx) => {
    const { tx } = ctx;
    const link = await tx.googleTaskLink.findUnique({ where: { id: linkId } });
    if (!link || link.dispatchState !== "PENDING") return null;
    await tx.$queryRaw`SELECT "id" FROM "GoogleTasksSource" WHERE "id" = ${link.sourceId} FOR UPDATE`;
    const fresh = await tx.googleTaskLink.findUniqueOrThrow({ where: { id: linkId } });
    if (fresh.dispatchState !== "PENDING") return null;
    const source = await tx.googleTasksSource.findUniqueOrThrow({ where: { id: fresh.sourceId } });
    const connection = await tx.googleTasksConnection.findUnique({ where: { id: CONNECTION_ID } });
    const admitted = eligible && !!fresh.taskId && !!fresh.triggerId && fresh.origin !== "BASELINE" &&
      source.enabled && source.mode === "DELIVER" && !!source.userId &&
      (fresh.routeState === "ROUTED" || source.deliveryBotId === fresh.dispatchBotId) &&
      source.generation === fresh.dispatchGeneration &&
      connection?.subject === source.subject && fresh.subject === source.subject;
    if (admitted) {
      // One executable task per bot: serialize Google admissions per bot across
      // sources and sweeps, and leave a busy bot's intent PENDING for a later pass.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`google-tasks-dispatch:${fresh.dispatchBotId}`}))`;
      const busy = await tx.agentTask.findFirst({
        where: { agentBotId: fresh.dispatchBotId!, status: { in: ["IN_PROGRESS", "PLANNING"] }, id: { not: fresh.taskId! } },
        select: { id: true },
      });
      if (busy) return "BUSY" as const;
    }
    const claimed = admitted && await ctx.writeStatus({
      taskId: fresh.taskId!,
      data: { status: "IN_PROGRESS", agentBotId: fresh.dispatchBotId!, response: null, dispatchClaimId: fresh.triggerId! },
      guard: { status: "QUEUED", agentBotId: null },
    });
    if (!claimed) {
      await tx.googleTaskLink.update({ where: { id: linkId }, data: { dispatchState: "SKIPPED" } });
      return null;
    }
    await ctx.record({ type: "task.dispatched", taskId: fresh.taskId!, projectId: source.projectId ?? null,
      meta: { botId: fresh.dispatchBotId, userId: source.userId, triggerMessageId: fresh.triggerId, source: "google-tasks" } });
    await tx.googleTaskLink.update({ where: { id: linkId }, data: { dispatchState: "CLAIMED" } });
    return { taskId: fresh.taskId!, botId: fresh.dispatchBotId!, userId: source.userId!, triggerId: fresh.triggerId! };
  }, TX);
  if (claim === "BUSY") return "PENDING";
  if (!claim) return "SKIPPED";

  let outcome: DispatchTaskOutcome;
  try {
    outcome = await (deps.dispatch ?? dispatchTaskToLlmBawt)({
      taskId: claim.taskId, botId: claim.botId, claimId: claim.triggerId, userId: claim.userId,
      fallbackOrigin: deps.fallbackOrigin ?? process.env.AGENT_ORIGIN ?? "http://localhost:3000",
      onQueued: async (queued) => {
        if (!queued.deliveryId || !queued.triggerMessageId) throw new Error("Queued dispatch lacks exact identity");
        await recordQueuedTaskDispatch(claim.taskId, {
          deliveryId: queued.deliveryId, triggerMessageId: queued.triggerMessageId,
          botId: claim.botId, userId: claim.userId, status: "queued", origin: "manual", claimId: claim.triggerId,
        });
      },
    });
  } catch (error) {
    console.warn("[google-tasks] dispatch outcome unknown; left for recovery lookup", error instanceof Error ? error.name : "unknown");
    return "CLAIMED";
  }
  // "uncertain" stays CLAIMED: only the recovery lookup may settle it, never a resend.
  if (outcome.status === "uncertain") return "CLAIMED";
  await prisma.googleTaskLink.updateMany({ where: { id: linkId, dispatchState: "CLAIMED" }, data: { dispatchState: "SENT" } });
  return "SENT";
}
