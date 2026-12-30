import type { Prisma } from "@prisma/client";
import removeMarkdown from "remove-markdown";
import { KANBAN_LANES } from "@/lib/taskBoard";
import type { HomeTask, TaskHomeReply } from "@/lib/taskHome";
import { prisma } from "./prisma";

const taskSelect = {
  id: true, shortId: true, title: true, status: true, updatedAt: true,
  focusRank: true, outcome: true, response: true, blockedReason: true, waitingReason: true,
} satisfies Prisma.AgentTaskSelect;
type DigestRow = Prisma.AgentTaskGetPayload<{ select: typeof taskSelect }>;
const SUMMARY_LANES = ["doing", "needs-you", "blocked"] as const;
const summaryLanes = KANBAN_LANES.filter((lane) => SUMMARY_LANES.some((id) => lane.id === id));

/** A bounded plain-text excerpt, not a generated progress claim. Full copy stays in the modal. */
export function taskHomeExcerpt(value: string | null): string {
  const text = removeMarkdown((value ?? "").replace(/```[\s\S]*?```/g, ""))
    .replace(/<[^>]*>/g, "").trim().split(/\n\s*\n/)[0]?.replace(/\s+/g, " ").trim() ?? "";
  if (text.length <= 120) return text;
  return `${text.slice(0, 117).replace(/\s+\S*$/, "").trimEnd()}…`;
}

function projectTask(row: DigestRow): HomeTask {
  let summaryLabel: HomeTask["summaryLabel"] = null;
  let summary = "";
  if (row.status === "BLOCKED") {
    summaryLabel = "Blocker";
    summary = taskHomeExcerpt(row.blockedReason);
  } else if (row.status === "WAITING") {
    summaryLabel = "Waiting";
    summary = taskHomeExcerpt(row.waitingReason);
  } else {
    // Outcomes on unfinished work can be a planned goal, not something shipped.
    const finished = ["COMPLETED", "REVIEW", "NEEDS_USER"].includes(row.status);
    const choices = finished
      ? [[row.outcome, "Outcome"], [row.response, "Update"]] as const
      : [[row.response, "Update"], [row.outcome, "Goal"]] as const;
    for (const [value, label] of choices) {
      summary = taskHomeExcerpt(value);
      if (summary) { summaryLabel = label; break; }
    }
  }
  return {
    id: row.id, shortId: row.shortId, title: row.title, status: row.status,
    updatedAt: row.updatedAt.toISOString(), focused: row.focusRank !== null,
    summary: summary || "Open task for details.", summaryLabel,
  };
}

/** Current task state, not audit events: a noisy task can occupy only one row.
 * Shares the board's task-read admission; audit history is unchanged elsewhere.
 */
export async function readTaskHome(limit: number, db = prisma): Promise<TaskHomeReply> {
  const [recent, focus, statuses] = await Promise.all([
    db.agentTask.findMany({
      where: { status: { not: "DELETED" }, archivedAt: null },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: limit,
      select: taskSelect,
    }),
    db.agentTask.findMany({
      where: { focusRank: { not: null }, status: { not: "DELETED" } },
      orderBy: [{ focusRank: "asc" }, { focusedAt: "asc" }, { id: "asc" }],
      // Leave room for a recent task, while keeping a one-row request focused.
      take: Math.min(3, Math.max(1, limit - 1)), select: taskSelect,
    }),
    db.agentTask.groupBy({
      by: ["status"], where: { status: { in: summaryLanes.flatMap((lane) => [...lane.statuses]) } },
      _count: { _all: true },
    }),
  ]);
  const counts = { doing: 0, "needs-you": 0, blocked: 0 };
  for (const id of SUMMARY_LANES) {
    const lane = summaryLanes.find((lane) => lane.id === id)!;
    counts[id] = statuses.reduce((sum, entry) => sum + (lane.statuses.includes(entry.status) ? entry._count._all : 0), 0);
  }
  const tasks = [...new Map([...focus, ...recent].map((row) => [row.id, row])).values()]
    .slice(0, limit).map(projectTask);
  return {
    counts, tasks,
  };
}
