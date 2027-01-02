import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { listBots } from "./botInfo";
import { llmFetch } from "./llmFetch";
import { mapLimit } from "./mapLimit";
import { taskWhere } from "./taskLookup";
import {
  RETRO_NOTES, byCost, canonicalRef, retroProcess, retroTotals, retroTurnMatcher, summarizeRetro, withLinks,
  type RetroFilter, type QuotaRead, type RetroTurn, type TaskRetro, type WeeklyRetro,
} from "../../src/lib/taskRetro";
import { timeSlots, usageByBot, usageTimeline, type TimeSlots } from "../../src/lib/usageTimeline";
import { spendRows, withBilling, type UsageCharges } from "../../src/lib/usageSpend";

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
/** A slice that reaches a cap is halved until it fits, so totals miss nothing.
 * Only an hour that is itself over the cap stays partial, and says so. */
const MIN_SLICE_MS = 3_600_000;
export function retroSlices({ start, end }: Window): Window[] {
  const last = Date.parse(end);
  const slices: Window[] = [];
  for (let from = Date.parse(start); from < last; from += SLICE_MS) {
    slices.push({ start: new Date(from).toISOString(), end: new Date(Math.min(from + SLICE_MS, last)).toISOString() });
  }
  return slices;
}

/** Narrow direct reads only. Never call task GET (which reconciles dispatch).
 * Covers every user and every bot of the installation, private and deleted
 * bots included, whoever is viewing: numbers only, never what was said. */
async function readUsage(refs?: string[], window?: Window) {
  const roster = await listBots({ fresh: true });
  if (!roster.length) throw new TaskRetroReadError("Bot roles are unavailable.");
  const scopedLinks = async (where: Prisma.AgentTaskTurnWhereInput) => {
    const links = await prisma.agentTaskTurn.findMany({
      where,
      select: { triggerMessageId: true, taskSession: { select: {
        botId: true, identity: { select: { botId: true } }, task: { select: { id: true, shortId: true } },
      } } },
      take: LIMIT + 1, orderBy: { id: "asc" },
    });
    if (links.length > LIMIT) throw new TaskRetroReadError("More than 20,000 relevant exact task links; usage is unavailable rather than silently undercounted.", 413);
    return links.filter((l) => l.taskSession.botId === l.taskSession.identity.botId);
  };
  // Seed only the requested task, not the lifetime link corpus. For a
  // weekly read the usage projection discovers the exact turn keys.
  const seed = refs ? await scopedLinks({ taskSession: { taskId: refs[0] } }) : [];
  const project = async (slice: Window | undefined, quota: boolean): Promise<ReadResult> => {
    const response = await llmFetch(null, "/v1/task-retros/read", {
      method: "POST", headers: { "Content-Type": "application/json" },
      timeoutMs: 20_000,
      body: JSON.stringify({
        ...(refs ? { task_refs: refs } : {}), ...slice, include_quota: quota ? "totals" : false,
        links: seed.map((l) => ({ bot_id: l.taskSession.botId, trigger_message_id: l.triggerMessageId,
          task_ref: l.taskSession.task.shortId })),
      }),
    });
    if (!response.ok) throw new TaskRetroReadError("Task usage is unavailable. The usage read API may not be active yet.");
    const result = await response.json() as ReadResult;
    if (!Array.isArray(result.turns) || !Array.isArray(result.messages)) throw new TaskRetroReadError("Invalid task usage response.");
    return result;
  };
  type Read = { slice: Window | undefined; exact: Awaited<ReturnType<typeof scopedLinks>>; data: ReadResult };
  const readSlice = async (slice: Window | undefined, quota: boolean): Promise<Read[]> => {
    const data = await project(slice, quota);
    if (slice && (data.truncated || data.messages_truncated)) {
      const from = Date.parse(slice.start);
      const span = Date.parse(slice.end) - from;
      if (span > MIN_SLICE_MS) {
        const middle = new Date(from + Math.floor(span / 2)).toISOString();
        return [...await readSlice({ start: slice.start, end: middle }, false),
          ...await readSlice({ start: middle, end: slice.end }, quota)];
      }
    }
    const triggers = [...new Set([...seed.map((l) => l.triggerMessageId),
      ...data.turns.map((t) => t.trigger_message_id),
    ].filter((t): t is string => t !== null))];
    // Expand same-trigger sibling links, including other tasks, to retain
    // ambiguity. Match the actual turn window, never linkedAt (which may be later).
    const exact = triggers.length ? await scopedLinks({ triggerMessageId: { in: triggers } }) : [];
    const linked = new Map<string, Set<string>>();
    for (const l of exact) {
      const key = `${l.taskSession.botId}\0${l.triggerMessageId}`;
      linked.set(key, (linked.get(key) ?? new Set()).add(l.taskSession.task.shortId));
    }
    data.turns = data.turns.map((t) => withLinks(t, [...linked.get(`${t.bot_id}\0${t.trigger_message_id}`) ?? []]));
    return [{ slice, exact, data }];
  };
  // The quota week is the same whatever the range, so one slice reads it: the
  // latest, which usually already covers most of it.
  const slices: Array<Window | undefined> = window ? retroSlices(window) : [undefined];
  const reads: Read[] = (await mapLimit(slices, SLICE_CONCURRENCY,
    (slice) => readSlice(slice, slice === slices[slices.length - 1]))).flat();
  const exact = reads.flatMap((r) => r.exact);
  const quota = reads[reads.length - 1].data.claude_quota;
  // A capped read that reaches into the quota week may lack some of the work
  // being estimated, even when the fleet total itself is complete.
  const cappedInQuotaWeek = quota !== null && reads.some(({ slice, data }) => data.truncated && (!slice
    || Date.parse(slice.start) < quota.fetched_at * 1000 && Date.parse(slice.end) > quota.start * 1000));
  const data: ReadResult = {
    turns: reads.flatMap((r) => r.data.turns), truncated: reads.some((r) => r.data.truncated),
    claude_quota: quota && { ...quota, truncated: quota.truncated || cappedInQuotaWeek },
    messages: reads.flatMap((r) => r.data.messages), messages_truncated: reads.some((r) => r.data.messages_truncated),
  };
  const rawRefs = [...new Set([
    ...data.turns.flatMap((t) => [t.task_ref, ...t.candidate_task_refs]),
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
  data.turns = [...new Map(data.turns.map((t) => [t.id, normalize(t)])).values()];
  data.messages = data.messages.map((m) => ({ ...m, task_ref: canonicalRef(m.task_ref, aliases) }));
  return { data, exact, tasks, tags: new Map(roster.map((b) => [b.slug, b.tags ?? []])) };
}

function warnings(data: ReadResult): string[] {
  return [
    ...(data.truncated ? ["Usage read reached 20,000 turns in one read. All totals and coverage are partial."] : []),
    ...(data.messages_truncated ? ["Inter-bot message read reached 20,000 deliveries; count unavailable."] : []),
    ...RETRO_NOTES,
  ];
}

export async function loadTaskRetro(ref: string): Promise<TaskRetro> {
  const task = await prisma.agentTask.findUnique({ where: taskWhere(ref), select: taskSelect });
  if (!task) throw new TaskRetroReadError("Task not found.", 404);
  const { data, tags, exact } = await readUsage([task.id, task.shortId]);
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
    ...summarizeRetro(assigned, candidates.length + missingLinks, missingLinks, tags, data.claude_quota),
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

/** Who pays for each access path, and the charges that chat turns don't hold (TASK-4556), by time slot. */
async function readCharges({ start, end }: Window, { edges }: TimeSlots): Promise<UsageCharges> {
  const query = new URLSearchParams({ start, end });
  for (const edge of edges.slice(0, -1)) query.append("edge", new Date(edge).toISOString());
  const response = await llmFetch(null, `/v1/usage/charges?${query}`, { timeoutMs: 20_000 });
  if (!response.ok) throw new TaskRetroReadError("Usage charges are unavailable.");
  return await response.json() as UsageCharges;
}

export async function loadWeeklyRetro(
  start: string, end: string, filter: RetroFilter = { bots: [], roles: [] }, timeZone = "UTC",
): Promise<WeeklyRetro> {
  const slots = timeSlots(start, end, timeZone);
  const [{ data, tags, tasks }, charges] = await Promise.all([
    readUsage(undefined, { start, end }), readCharges({ start, end }, slots)]);
  const known = new Set(tasks.map((t) => t.shortId));
  // A renamed bot is one bot (TASK-4556): its old name counts, and filters, as its current one.
  const { deleted } = charges.bots;
  const renamed = new Map(Object.entries(charges.bots.renamed));
  const now = (bot: string) => renamed.get(bot) ?? bot;
  charges.background = charges.background.map((row) => row.bot_id ? { ...row, bot_id: now(row.bot_id) } : row);
  // TASK-2752: bot/role filters narrow every total, breakdown and task row.
  const match = retroTurnMatcher({ ...filter, bots: filter.bots.map(now) }, tags);
  const turns = data.turns.map((t) => withBilling({ ...t, bot_id: now(t.bot_id) }, charges.paths)).filter(match);
  const assigned = turns.filter((t) => t.task_ref !== null && known.has(t.task_ref));
  const unassigned = turns.filter((t) => t.task_ref === null || !known.has(t.task_ref));
  const byTask = new Map<string, RetroTurn[]>();
  for (const turn of assigned) {
    const list = byTask.get(turn.task_ref!);
    if (list) list.push(turn); else byTask.set(turn.task_ref!, [turn]);
  }
  const everyone = !filter.bots.length && !filter.roles.length;
  const ofBot = (bot: string) => match({ bot_id: bot, message_kind: null });
  return {
    start, end, ...summarizeRetro(assigned, turns.length, 0, tags, data.claude_quota),
    tasks: tasks.map((t) => ({ shortId: t.shortId, title: t.title, status: t.status,
      totals: retroTotals(byTask.get(t.shortId) ?? []) }))
      .filter((t) => t.totals.turns > 0)
      .sort(byCost),
    timeline: usageTimeline(assigned, slots),
    unattributed: retroTotals(unassigned), warnings: warnings(data),
    // Every matching turn, linked to a task or not.
    spend: spendRows(turns, charges, ofBot, everyone),
    ...usageByBot(turns, charges.background.filter((row) => row.bot_id ? ofBot(row.bot_id) : everyone), slots),
    deletedBots: deleted,
  };
}
