import type { Prisma } from "@prisma/client";

/**
 * Single source of truth for task substring search: which text fields a query
 * matches. Shared by GET /api/tasks/tasks `?q=` and the semantic-search keyword
 * fallback so the two can never drift (TASK-1010 added `outcome`).
 * `labelsWithIt`: the labels in use that contain the query, looked up first by
 * taskSearchWhere because Prisma only matches a whole list entry.
 */
export function taskTextSearchOr(query: string, labelsWithIt: string[] = []): Prisma.AgentTaskWhereInput[] {
  return [
    ...(labelsWithIt.length ? [{ labels: { hasSome: labelsWithIt } }] : []),
    { title: { contains: query, mode: "insensitive" } },
    { description: { contains: query, mode: "insensitive" } },
    { outcome: { contains: query, mode: "insensitive" } },
    { shortId: { contains: query, mode: "insensitive" } },
  ];
}

/** The fields relevance ranking reads; everything else matched the query in
 *  description, outcome or a shortId substring (TASK-1592). */
export interface TaskSearchCandidate {
  id: string;
  shortId: string;
  title: string;
  updatedAt: Date;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Relevance tier for a task that already matched `taskTextSearchOr(query)`,
 * lower is better: 0 exact shortId ("TASK-1540" or a bare "1540"), 1 the
 * query as a whole word or phrase in the title, 2 a title substring, 3 a
 * match only in description, outcome or part of the shortId.
 */
export function taskSearchTier(task: Pick<TaskSearchCandidate, "shortId" | "title">, query: string): number {
  const q = query.trim().toLowerCase();
  const shortId = task.shortId.toLowerCase();
  if (shortId === q || (/^\d+$/.test(q) && shortId === `task-${q}`)) return 0;
  const title = task.title.toLowerCase();
  if (!q || !title.includes(q)) return 3;
  const word = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(q)}(?![\\p{L}\\p{N}_])`, "u");
  return word.test(title) ? 1 : 2;
}

/** Best tier first, then newest, then id so offset paging is stable. */
export function compareTaskSearchMatches(query: string) {
  const tiers = new Map<string, number>();
  const tier = (t: TaskSearchCandidate) => {
    let value = tiers.get(t.id);
    if (value === undefined) {
      value = taskSearchTier(t, query);
      tiers.set(t.id, value);
    }
    return value;
  };
  return (a: TaskSearchCandidate, b: TaskSearchCandidate): number =>
    tier(a) - tier(b)
    || b.updatedAt.getTime() - a.updatedAt.getTime()
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
