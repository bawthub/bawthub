/**
 * Task lookup helpers — ported from src/app/api/tasks/tasks/taskLookup.ts.
 */

import { prisma } from "./prisma";

const SHORT_ID_RE = /^TASK-\d+$/i;

/** Build a Prisma `where` clause from a URL param that may be a UUID or shortId. */
export function taskWhere(idOrShortId: string) {
  return SHORT_ID_RE.test(idOrShortId)
    ? { shortId: idOrShortId.toUpperCase() }
    : { id: idOrShortId };
}

/** Resolve a URL param to a task UUID. Returns null if a shortId doesn't match. */
export async function resolveTaskId(
  idOrShortId: string,
): Promise<string | null> {
  if (!SHORT_ID_RE.test(idOrShortId)) return idOrShortId;

  const task = await prisma.agentTask.findUnique({
    where: { shortId: idOrShortId.toUpperCase() },
    select: { id: true },
  });
  return task?.id ?? null;
}
