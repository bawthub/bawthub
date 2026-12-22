import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { listBots } from "./botInfo";
import { resolveLlmUrl } from "./llmUrl";
import { taskWhere } from "./taskLookup";
import {
  canonicalRef, retroProcess, retroTotals, retroTurnMatcher, summarizeRetro, type RetroFilter,
  type QuotaRead, type RetroTurn, type TaskRetro, type WeeklyRetro,
} from "../../src/lib/taskRetro";

const LIMIT = 20_000;
export class TaskRetroReadError extends Error {
  constructor(message: string, readonly status: 404 | 413 | 503 = 503) { super(message); }
}
type ReadResult = {
  turns: RetroTurn[]; truncated: boolean; claude_quota: QuotaRead | null;
  messages: Array<{ id: string; task_ref: string }>; messages_truncated: boolean;
};
const taskSelect = { id: true, shortId: true, title: true, status: true, createdAt: true } as const;

type Window = { start: string; end: string };
/** The read API takes at most 7 days and 20,000 turns per call, so a longer
 * range is read as consecutive half-open slices and merged. */
const SLICE_MS = 7 * 86_400_000;
const SLICE_CONCURRENCY = 3;
export function retroSlices({ start, end }: Window): Window[] {
  const last = Date.parse(end);
  const slices: Window[] = [];
  for (let from = Date.parse(start); from < last; from += SLICE_MS) {
    slices.push({ start: new Date(from).toISOString(), end: new Date(Math.min(from + SLICE_MS, last)).toISOString() });
  }
  return slices;
}

/** Narrow direct reads only. Never call task GET (which reconciles dispatch). */
async function readUsage(userId: string, refs?: string[], window?: Window) {
  const roster = await listBots({ fresh: true });
  if (!roster.length) throw new TaskRetroReadError("Bot visibility is unavailable.");
  const visible = roster.filter((b) => b.tags !== null && !b.tags.includes("private"));
  const bots = visible.map((b) => b.slug);
  const scopedLinks = async (where: Prisma.AgentTaskTurnWhereInput, taskId?: string) => {
    const links = await prisma.agentTaskTurn.findMany({
      where: { ...where, taskSession: { userId, botId: { in: bots },
        identity: { is: { userId, botId: { in: bots } } },
        ...(taskId ? { taskId } : {}),
      } },
      select: { triggerMessageId: true, taskSession: { select: {
        botId: true, identity: { select: { botId: true } }, task: { select: { id: true, shortId: true } },
      } } },
      take: LIMIT + 1, orderBy: { id: "asc" },
    });
    if (links.length > LIMIT) throw new TaskRetroReadError("More than 20,000 relevant exact task links; retro is unavailable rather than silently undercounted.", 413);
    return links.filter((l) => l.taskSession.botId === l.taskSession.identity.botId);
  };
  // Seed only the requested task, not the user's lifetime link corpus. For a
  // weekly read the first usage projection discovers the exact turn keys.
  const seed = refs ? await scopedLinks({}, refs[0]) : [];
  const url = await resolveLlmUrl();
  const project = async (links: typeof seed, slice: Window | undefined, quota: boolean): Promise<ReadResult> => {
    const response = await fetch(`${url}/v1/task-retros/read`, {
      method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        user_id: userId, ...(refs ? { task_refs: refs } : {}), ...slice, ...(quota ? {} : { include_quota: false }),
        links: links.map((l) => ({ bot_id: l.taskSession.botId, trigger_message_id: l.triggerMessageId,
          task_ref: l.taskSession.task.shortId })),
      }),
    });
    if (!response.ok) throw new TaskRetroReadError("Task usage is unavailable. The retro read API may not be active yet.");
    const result = await response.json() as ReadResult;
    if (!Array.isArray(result.turns) || !Array.isArray(result.messages)) throw new TaskRetroReadError("Invalid task usage response.");
    return result;
  };
  const readSlice = async (slice: Window | undefined, quota: boolean) => {
    const first = await project(seed, slice, quota);
    const triggers = [...new Set([...seed.map((l) => l.triggerMessageId),
      ...first.turns.map((t) => t.trigger_message_id),
      ...(first.claude_quota?.turns ?? []).map((t) => t.trigger_message_id),
    ].filter((t): t is string => t !== null))];
    // Expand same-trigger sibling links, including other tasks, to retain
    // ambiguity. Match the actual turn window, never linkedAt (which may be later).
    const exact = triggers.length ? await scopedLinks({ triggerMessageId: { in: triggers } }) : [];
    return { exact, data: exact.length ? await project(exact, slice, quota) : first };
  };
  // The quota week is the same whatever the range, so only the first slice reads it.
  const slices: Array<Window | undefined> = window ? retroSlices(window) : [undefined];
  const reads: Array<Awaited<ReturnType<typeof readSlice>>> = [];
  for (let i = 0; i < slices.length; i += SLICE_CONCURRENCY) {
    reads.push(...await Promise.all(slices.slice(i, i + SLICE_CONCURRENCY)
      .map((slice, j) => readSlice(slice, i + j === 0))));
  }
  const exact = reads.flatMap((r) => r.exact);
  const data: ReadResult = {
    turns: reads.flatMap((r) => r.data.turns), truncated: reads.some((r) => r.data.truncated),
    claude_quota: reads[0].data.claude_quota,
    messages: reads.flatMap((r) => r.data.messages), messages_truncated: reads.some((r) => r.data.messages_truncated),
  };
  const rawRefs = [...new Set([
    ...data.turns.flatMap((t) => [t.task_ref, ...t.candidate_task_refs]),
    ...(data.claude_quota?.turns ?? []).map((t) => t.task_ref),
    ...data.messages.map((m) => m.task_ref), ...(refs ?? []),
  ].filter((r): r is string => r !== null).map((r) => canonicalRef(r, new Map())))];
  const tasks = rawRefs.length ? await prisma.agentTask.findMany({
    where: { OR: [{ id: { in: rawRefs } }, { shortId: { in: rawRefs } }] },
    select: taskSelect, take: LIMIT + 1,
  }) : [];
  if (tasks.length > LIMIT) throw new TaskRetroReadError("Too many referenced tasks.", 413);
  const aliases = new Map(tasks.flatMap((t) => [[t.id, t.shortId], [t.shortId, t.shortId]]));
  const normalize = (turn: RetroTurn): RetroTurn => ({
    ...turn, task_ref: turn.task_ref ? canonicalRef(turn.task_ref, aliases) : null,
    candidate_task_refs: turn.candidate_task_refs.map((r) => canonicalRef(r, aliases)),
    linked_tasks: turn.linked_tasks.map((r) => canonicalRef(r, aliases)),
  });
  const unique = (turns: RetroTurn[]) => [...new Map(turns.map((t) => [t.id, normalize(t)])).values()];
  data.turns = unique(data.turns);
  if (data.claude_quota) {
    const known = new Set(tasks.map((t) => t.shortId));
    data.claude_quota.turns = unique(data.claude_quota.turns)
      .map((t) => ({ ...t, task_ref: t.task_ref && known.has(t.task_ref) ? t.task_ref : null }));
  }
  data.messages = data.messages.map((m) => ({ ...m, task_ref: canonicalRef(m.task_ref, aliases) }));
  return { data, exact, tasks, tags: new Map(visible.map((b) => [b.slug, b.tags!])) };
}

function warnings(data: ReadResult): string[] {
  return [
    ...(data.truncated ? ["Usage read reached 20,000 turns in a week. All totals and coverage are partial."] : []),
    ...(data.messages_truncated ? ["Inter-bot message read reached 20,000 deliveries; count unavailable."] : []),
    "API-equivalent USD is not a subscription invoice. Missing usage stays unmeasured; partial sums are lower bounds.",
    "Attribution coverage is over known candidate turns, not proof all historical task work was captured. Legacy unlinked turns cannot be recovered from prose.",
    "Roles use structured review delivery kind, otherwise current tags (inferred). Combined tags form one bucket; costs are not counted twice.",
  ];
}

export async function loadTaskRetro(ref: string, userId: string): Promise<TaskRetro> {
  const task = await prisma.agentTask.findUnique({ where: taskWhere(ref), select: taskSelect });
  if (!task) throw new TaskRetroReadError("Task not found.", 404);
  const { data, tags, exact } = await readUsage(userId, [task.id, task.shortId]);
  const assigned = data.turns.filter((t) => t.task_ref === task.shortId);
  const candidates = data.turns.filter((t) => t.candidate_task_refs.includes(task.shortId));
  const keys = new Set(data.turns.map((t) => `${t.bot_id}\0${t.trigger_message_id}`));
  const missingLinks = new Set(exact.filter((l) => l.taskSession.task.id === task.id
    && !keys.has(`${l.taskSession.botId}\0${l.triggerMessageId}`))
    .map((l) => `${l.taskSession.botId}\0${l.triggerMessageId}`)).size;
  const [activities, reviews] = await Promise.all([
    prisma.agentActivity.findMany({
      where: { taskId: task.id, type: { in: ["task.dispatched", "task.status_changed"] } },
      select: { type: true, meta: true, createdAt: true }, take: LIMIT + 1, orderBy: { createdAt: "asc" },
    }),
    prisma.agentTaskReview.findMany({
      where: { taskId: task.id },
      select: { createdAt: true, verdict: true, round: true, rechecksReviewId: true,
        findings: { select: { resolution: true, resolvedAt: true, resolutionRevision: true, resolvedByReviewId: true } } },
      take: LIMIT + 1, orderBy: { createdAt: "asc" },
    }),
  ]);
  if (activities.length > LIMIT || reviews.length > LIMIT) throw new TaskRetroReadError("Process read limit exceeded.", 413);
  return {
    task: { shortId: task.shortId, title: task.title, status: task.status },
    ...summarizeRetro(assigned, candidates.length + missingLinks, missingLinks, tags, data.claude_quota, task.shortId),
    process: retroProcess(task.createdAt.toISOString(), task.status,
      activities.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() })),
      reviews.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(),
        findings: r.findings.map((f) => ({ ...f, resolvedAt: f.resolvedAt?.toISOString() ?? null })) })),
      assigned, data.messages_truncated ? null : data.messages.filter((m) => m.task_ref === task.shortId).length),
    warnings: [...warnings(data),
      "Process counts reflect recorded events only. Fix cycles count distinct FIXED resolution revisions (or resolving review IDs); missing fix identity is unavailable, not an inferred coding iteration. Gate attempts are not reliably task-indexed and remain unavailable.",
      "Missing lifecycle audit timestamps remain unavailable; updatedAt is never treated as completion time."],
  };
}

export async function loadWeeklyRetro(
  userId: string, start: string, end: string, filter: RetroFilter = { bots: [], roles: [] },
): Promise<WeeklyRetro> {
  const { data, tags, tasks } = await readUsage(userId, undefined, { start, end });
  const known = new Set(tasks.map((t) => t.shortId));
  // TASK-2752: bot/role filters narrow every total, breakdown and task row.
  const match = retroTurnMatcher(filter, tags);
  const turns = data.turns.filter(match);
  const assigned = turns.filter((t) => t.task_ref !== null && known.has(t.task_ref));
  const unassigned = turns.filter((t) => t.task_ref === null || !known.has(t.task_ref));
  const byTask = new Map<string, RetroTurn[]>();
  for (const turn of assigned) {
    const list = byTask.get(turn.task_ref!);
    if (list) list.push(turn); else byTask.set(turn.task_ref!, [turn]);
  }
  return {
    start, end, ...summarizeRetro(assigned, turns.length, 0, tags, data.claude_quota, undefined, { start, end }, match),
    tasks: tasks.map((t) => ({ shortId: t.shortId, title: t.title, status: t.status,
      totals: retroTotals(byTask.get(t.shortId) ?? []) }))
      .filter((t) => t.totals.turns > 0)
      .sort((a, b) => (b.totals.metrics.cost_usd.value ?? -1) - (a.totals.metrics.cost_usd.value ?? -1)),
    unattributed: retroTotals(unassigned), warnings: warnings(data),
  };
}
