/**
 * TASK-1380: archiving finished tasks off the board's Done lane. archivedAt
 * (null = not archived) lives on AgentTask. Archiving only hides a task from
 * Done: every list, the search and the status view still show it. Shared by
 * the Hono server and the board.
 *
 * Invariant: archivedAt is set only while the task is archivable. Every task
 * writer that moves a task to any other status clears it (server/lib/taskWrites/rows.ts),
 * so reopening a task unarchives it.
 */

/** The finished statuses a task can be archived in: the board's Done lane. */
export const ARCHIVABLE_STATUSES = ["COMPLETED", "FAILED", "CANCELLED"] as const;

export function isArchivable(status: unknown): boolean {
  return (ARCHIVABLE_STATUSES as readonly unknown[]).includes(status);
}

export function isArchived(task: { archivedAt?: string | Date | null }): boolean {
  return task.archivedAt != null;
}

export type ArchivedParseResult = { ok: true; value: boolean } | { ok: false; error: string };

/** Validate the PATCH `archived` field (shape only; the status is checked under the row lock). */
export function parseArchivedInput(value: unknown): ArchivedParseResult {
  return typeof value === "boolean" ? { ok: true, value } : { ok: false, error: "archived must be true or false" };
}

/** The error for archiving a task whose resulting status is `status`, or null when it can be archived. */
export function archiveStatusError(status: string): string | null {
  return isArchivable(status) ? null : `Only ${ARCHIVABLE_STATUSES.join(", ")} tasks can be archived (status is ${status})`;
}
