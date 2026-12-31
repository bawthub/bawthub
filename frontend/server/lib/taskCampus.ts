import type { TaskStatus } from "@prisma/client";
import { isInactiveBot, isPrivateBot } from "@/lib/botTags";
import { CAMPUS_AUDIT_WINDOW_MS, CAMPUS_CHANGED_LIMIT, CAMPUS_NOTES_LIMIT, type CampusTaskSnapshot, type CampusTaskTell } from "@/lib/taskCampus";
import { TASK_STATUSES, TASK_STATUS_INFO } from "@/lib/taskStatuses";
import { listBots } from "./botInfo";
import { prisma } from "./prisma";

const open = TASK_STATUSES.filter((s) => TASK_STATUS_INFO[s].group === "open");
const closed = TASK_STATUSES.filter((s) => TASK_STATUS_INFO[s].group === "closed");
const kinds = ["task.created", "task.updated", "task.status_changed"];
const editFields = new Set(["title", "description", "outcome", "response", "priority", "projectId", "agentBotId", "dependsOn", "imageUrls", "checkLinks", "specArtifacts", "labels"]);

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function campusAuditKind(type: string, meta: unknown, status: TaskStatus): CampusTaskTell["kind"] | undefined {
  const details = record(meta);
  if (type === "task.status_changed" && details?.reason === "work_started") return;
  if (closed.includes(status)) {
    return type === "task.status_changed" && details?.to === status ? "close" : undefined;
  }
  if (!open.includes(status)) return;
  if (type === "task.created") return "create";
  if (type === "task.status_changed" && details?.to === status) return "update";
  if (type === "task.updated" && Array.isArray(details?.changes) && details.changes.some((change) => {
    const field = record(change)?.field;
    return typeof field === "string" && editFields.has(field);
  })) return "update";
}

export function campusChangedIds(value: string | undefined, max = CAMPUS_CHANGED_LIMIT): string[] {
  const ids = value?.split(",") ?? [];
  return ids.length <= max && ids.every((id) => /^[a-z0-9_-]{1,64}$/i.test(id)) ? [...new Set(ids)] : [];
}

/** A minimal projection of the existing list/history scope. The invalidation
 * names candidates, not authors. No audit data leaves here for off-board or
 * nonvisible bots; a latest human write cannot be credited to an older bot. */
export async function readCampusTasks(changed: string[], previous: string[], after: number): Promise<CampusTaskSnapshot> {
  const sampledAt = Date.now();
  const live = changed.length > 0 && Number.isSafeInteger(after) && after > 0 && after <= sampledAt;
  const { notes, candidates } = await prisma.$transaction(async (tx) => {
    const notes = await tx.agentTask.findMany({
      where: { status: { in: open }, archivedAt: null },
      select: { id: true, shortId: true, title: true, status: true, updatedAt: true },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: CAMPUS_NOTES_LIMIT,
    });
    const candidates: Array<CampusTaskTell & { bot: boolean }> = [];
    if (!live) return { notes, candidates };
    const eligible = new Map(notes.map((note) => [note.id, note.status]));
    const closing = changed.filter((id) => !eligible.has(id) && previous.includes(id));
    if (closing.length > 0) {
      const rows = await tx.agentTask.findMany({
        where: { id: { in: closing }, archivedAt: null, status: { in: closed } },
        select: { id: true, status: true },
      });
      for (const row of rows) eligible.set(row.id, row.status);
    }
    const ids = changed.filter((id) => eligible.has(id));
    if (ids.length === 0) return { notes, candidates };
    const audits = await tx.agentActivity.findMany({
      where: { taskId: { in: ids }, type: { in: kinds }, createdAt: { gt: new Date(Math.max(after, sampledAt - CAMPUS_AUDIT_WINDOW_MS)) } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, taskId: true, type: true, actorType: true, actorId: true, meta: true },
      take: CAMPUS_CHANGED_LIMIT * 4 + 1,
    });
    if (audits.length > CAMPUS_CHANGED_LIMIT * 4) return { notes, candidates }; // overloaded: reconcile quietly
    const resolved = new Set<string>();
    for (const row of audits) {
      if (!row.taskId || resolved.has(row.taskId)) continue;
      const kind = campusAuditKind(row.type, row.meta, eligible.get(row.taskId)!);
      if (!kind) continue;
      resolved.add(row.taskId);
      candidates.push({ id: row.id, taskId: row.taskId, actor: row.actorId ?? "", kind, bot: row.actorType === "bot" });
    }
    return { notes, candidates };
  }, { isolationLevel: "RepeatableRead" });
  const visible = new Set(candidates.some((row) => row.bot && row.actor)
    ? (await listBots({ fresh: true })).filter((bot) => !isPrivateBot(bot) && !isInactiveBot(bot)).map((bot) => bot.slug)
    : []);
  return {
    sampledAt,
    notes: notes.map((note) => ({ ...note, updatedAt: note.updatedAt.toISOString() })),
    tells: candidates.filter((row) => row.bot && visible.has(row.actor)).map(({ id, taskId, actor, kind }) => ({ id, taskId, actor, kind })),
  };
}
