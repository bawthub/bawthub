/**
 * TASK-2604: an overwrite of a task's response or description keeps the text
 * it replaced, so a lost note can be read back and restored with a normal
 * update. The activity log stays body-free (TASK-1534); the old text lives in
 * AgentTaskTextRevision, newest KEEP per task and field.
 */
import type { Prisma } from "@prisma/client";

export const REVISION_FIELDS = ["response", "description"] as const;
export type RevisionField = typeof REVISION_FIELDS[number];
export const KEEP = 10;

/** The previous values this write replaced: only non-empty text that actually changed. */
export function replacedText(
  before: Partial<Record<RevisionField, string | null>>,
  after: Partial<Record<RevisionField, unknown>>,
): { field: RevisionField; value: string }[] {
  const out: { field: RevisionField; value: string }[] = [];
  for (const field of REVISION_FIELDS) {
    if (!(field in after)) continue;
    const old = before[field];
    if (typeof old !== "string" || old.trim() === "") continue;
    if ((after[field] ?? null) === old) continue;
    out.push({ field, value: old });
  }
  return out;
}

/** Store the replaced text and keep only the newest KEEP per field. Runs inside the write's transaction. */
export async function keepReplacedText(
  tx: Prisma.TransactionClient,
  taskId: string,
  actor: { actorType: string; actorId: string | null },
  replaced: { field: RevisionField; value: string }[],
): Promise<void> {
  for (const { field, value } of replaced) {
    await tx.agentTaskTextRevision.create({ data: { taskId, field, value, actorType: actor.actorType, actorId: actor.actorId } });
    const stale = await tx.agentTaskTextRevision.findMany({
      where: { taskId, field }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: KEEP, select: { id: true },
    });
    if (stale.length) await tx.agentTaskTextRevision.deleteMany({ where: { id: { in: stale.map((row) => row.id) } } });
  }
}
