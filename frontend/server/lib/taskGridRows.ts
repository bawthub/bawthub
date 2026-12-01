/**
 * TASK-1346: the lean row GET /api/tasks/grid sends per task.
 *
 * All Tasks and the Board load every task, so each row carries only what they
 * show: scalars, counts, a slim project, and short excerpts of the long text
 * fields. The full description/response live in the task popup (its own
 * fetch); All Tasks search reaches them through GET /api/tasks/grid/search.
 */

/** Characters of description/response a grid row keeps. */
export const GRID_TEXT_EXCERPT_CHARS = 160;

export function gridExcerpt(text: string | null | undefined): string | null {
  if (text == null) return null;
  if (text.length <= GRID_TEXT_EXCERPT_CHARS) return text;
  return `${text.slice(0, GRID_TEXT_EXCERPT_CHARS).trimEnd()}…`;
}

interface GridProjectInput {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  agentBotId: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface GridTaskInput {
  shortId: string;
  status?: string;
  activities?: readonly { createdAt: Date | string; meta: unknown }[];
  description: string | null;
  response: string | null;
  imageUrls: string[];
  steps: { status: string }[];
  _count: { steps: number; dependsOn: number; dependedOnBy: number; activities: number; uploads: number };
  project: GridProjectInput | null;
}

/** Task fields a grid row never carries: replaced by counts/excerpts, or unused (embedding bookkeeping). */
const DROPPED = ["steps", "_count", "project", "description", "response", "embeddingTextHash", "embeddingUpdatedAt", "activities"] as const;
type Dropped = (typeof DROPPED)[number];

/** Ignore old/mismatching audit data, including rows created directly in a status. */
export function statusSinceOf(task: Pick<GridTaskInput, "status" | "activities">): string | null {
  const last = task.activities?.[0];
  const meta = last?.meta;
  if (!last || !meta || typeof meta !== "object" || !("to" in meta) || meta.to !== task.status) return null;
  return last.createdAt instanceof Date ? last.createdAt.toISOString() : last.createdAt;
}

export function gridRowOf<T extends GridTaskInput>(t: T) {
  const scalar = Object.fromEntries(
    Object.entries(t).filter(([key]) => !DROPPED.some((field) => field === key)),
  ) as Omit<T, Dropped>;
  const { project, _count } = t;
  return {
    ...scalar,
    statusSince: statusSinceOf(t),
    description: gridExcerpt(t.description),
    response: gridExcerpt(t.response),
    project: project ? {
      id: project.id, name: project.name, color: project.color, icon: project.icon,
      agentBotId: project.agentBotId, createdAt: project.createdAt, updatedAt: project.updatedAt,
    } : null,
    stepsTotal: _count.steps,
    stepsDone: t.steps.filter((s) => s.status === "COMPLETED").length,
    dependsOnCount: _count.dependsOn, dependedOnByCount: _count.dependedOnBy,
    activitiesCount: _count.activities, uploadsCount: _count.uploads,
    imageCount: t.imageUrls.length, url: `/tasks/tasks/${t.shortId}`,
  };
}
