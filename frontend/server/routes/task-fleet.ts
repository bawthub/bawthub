/**
 * TASK-1754: what each agent bot is actually working on, and which Doing
 * tasks have gone quiet.
 *
 *   GET /api/tasks/refs?ref=TASK-1&ref=<cuid>  → { tasks: { [ref]: TaskRef } }
 *   GET /api/tasks/fleet                       → FleetView
 *   GET /api/tasks/fleet/assigned?bot=<id>     → compact action-card slice
 *   GET /api/tasks/fleet/coordinator           → { bot } new tasks default to (TASK-3054)
 *
 * llm-bawt resolves each turn's task (GET /v1/turn-tasks: the turn's own
 * association, the delivery that started it, or its newest task mutation);
 * this side only joins titles and statuses. When llm-bawt can't be read the
 * view says so (available: false) and marks nothing stale: unknown is not idle.
 */

import type { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { TASK_STATUSES, TASK_STATUS_INFO } from "@/lib/taskStatuses";
import type { BotActionTasks } from "@/lib/botActionTasks";
import type { FleetBotTask, FleetView, TaskRef } from "@/lib/wire/tasks";
import { prisma } from "../lib/prisma";
import { canonicalRef, fetchRunningTurns, fetchTurnTasks, runningTurnCard, SHORT_ID_RE, type TurnTask } from "../lib/turnTasks";
import type { AppEnv } from "../lib/env";
import { fetchHolders, pickHolder } from "../lib/monitorWakes";

/** How far back the fleet view reads turns (each bot's last task). */
export const FLEET_HOURS = 24;
/**
 * TASK-1597: a Doing task whose owner is idle and that no turn has worked on
 * (and nobody has updated) for this long is stale. Shorter than FLEET_HOURS so
 * a quiet afternoon shows up the same day.
 */
export const STALE_HOURS = 4;
const MAX_REFS = 500;

/** Each ref (shortId in any case, or cuid) to its task; unknown refs are absent. */
export async function lookupTaskRefs(refs: readonly string[]): Promise<Map<string, TaskRef>> {
  const wanted = [...new Set(refs.map((r) => r.trim()).filter(Boolean))].slice(0, MAX_REFS);
  const shortIds = wanted.filter((r) => SHORT_ID_RE.test(r)).map(canonicalRef);
  const ids = wanted.filter((r) => !SHORT_ID_RE.test(r));
  if (wanted.length === 0) return new Map();
  const rows = await prisma.agentTask.findMany({
    where: { OR: [{ shortId: { in: shortIds } }, { id: { in: ids } }] },
    select: { id: true, shortId: true, title: true, status: true },
  });
  const byShort = new Map(rows.map((r) => [r.shortId.toUpperCase(), r]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const found = new Map<string, TaskRef>();
  for (const ref of wanted) {
    const row = SHORT_ID_RE.test(ref) ? byShort.get(canonicalRef(ref).toUpperCase()) : byId.get(ref);
    if (row) found.set(ref, { id: row.id, shortId: row.shortId, title: row.title, status: String(row.status) });
  }
  return found;
}

/**
 * Per bot: its confirmed executing turn's task, else its newest ended turn's.
 * The task resolver includes unfinished rows, including reservations; only
 * the existing active-only read confirms a current link. Keep the stale
 * check conservative: even an unconfirmed open row suppresses it.
 */
export function buildFleetView(
  turns: readonly TurnTask[] | null,
  refs: ReadonlyMap<string, TaskRef>,
  doing: ReadonlyArray<{ id: string; updatedAt: Date; agentBotId: string | null }>,
  now: number,
  active: readonly { id?: string; bot_id?: string }[] | null,
  hours = STALE_HOURS,
): FleetView {
  const executing = active && [...new Set(active.flatMap((row) => row.bot_id ? [row.bot_id] : []))];
  if (turns === null) return { available: false, windowHours: hours, bots: {}, executing, stale: [] };
  const bots: Record<string, FleetBotTask> = {};
  const lastWork = new Map<string, number>();
  const busy = new Set(executing ?? []);
  const activeById = new Map(active?.map((row) => [row.id, row.bot_id]));
  for (const turn of turns) {
    const open = turn.ended_at === null;
    if (open) busy.add(turn.bot_id);
    const task = refs.get(turn.task_ref);
    if (!task) continue;
    const at = open ? now : Date.parse(turn.ended_at ?? "");
    if (Number.isFinite(at)) lastWork.set(task.id, Math.max(lastWork.get(task.id) ?? 0, at));
    const running = open && activeById.get(turn.turn_id) === turn.bot_id;
    if (open && !running) continue;
    const current = bots[turn.bot_id];
    if (current && (current.running || !running)) continue;
    bots[turn.bot_id] = { task, source: turn.source, running, at: running ? turn.started_at : turn.ended_at };
  }
  if (executing === null) return { available: true, windowHours: hours, bots, executing, stale: [] };
  const cutoff = now - hours * 3_600_000;
  const stale = doing
    .filter((t) => !(t.agentBotId && busy.has(t.agentBotId)))
    .filter((t) => (lastWork.get(t.id) ?? 0) < cutoff && t.updatedAt.getTime() < cutoff)
    .map((t) => t.id);
  return { available: true, windowHours: hours, bots, executing, stale };
}

const ACTION_TASK_LIMIT = 3;
const openActionTask = {
  archivedAt: null,
  status: { in: TASK_STATUSES.filter((status) => TASK_STATUS_INFO[status].group === "open") },
} satisfies Prisma.AgentTaskWhereInput;
const actionTaskSelect = { id: true, shortId: true, title: true, status: true } as const;

async function getBotActionTasks(bot: string): Promise<BotActionTasks> {
  const assignedRead = {
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    select: actionTaskSelect,
    take: ACTION_TASK_LIMIT,
  } satisfies Prisma.AgentTaskFindManyArgs;
  // Take a bounded slice of Doing first, even if newer parked cards exist.
  // Read both groups through the same task table and assignee field as Tasks.
  const [turnCard, doing, other] = await Promise.all([
    runningTurnCard(bot),
    prisma.agentTask.findMany({ ...assignedRead, where: { ...openActionTask, agentBotId: bot, status: "IN_PROGRESS" } }),
    prisma.agentTask.findMany({ ...assignedRead, where: {
      ...openActionTask, agentBotId: bot, status: { ...openActionTask.status, not: "IN_PROGRESS" },
    } }),
  ]);
  const { ref } = turnCard;
  let current = null;
  if (ref) {
    current = await prisma.agentTask.findFirst({
      where: {
        ...openActionTask,
        OR: [{ agentBotId: bot }, { agentBotId: null }],
        ...(SHORT_ID_RE.test(ref) ? { shortId: ref } : { id: ref }),
      },
      select: actionTaskSelect,
    });
  }
  const seen = new Set(current ? [current.id] : []);
  const assigned = [];
  for (const row of [...doing, ...other]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    assigned.push(row);
    if (assigned.length === ACTION_TASK_LIMIT - Number(current !== null)) break;
  }
  return { current, turnLinkAvailable: turnCard.known, assigned };
}

export function registerTaskFleetRoutes(routes: Hono<AppEnv>): void {
  routes.get("/api/tasks/fleet/assigned", async (c) => {
    const bot = c.req.query("bot")?.trim();
    if (!bot || bot.length > 128) return c.json({ error: "A bot id is required" }, 400);
    c.header("Cache-Control", "no-store");
    return c.json(await getBotActionTasks(bot));
  });

  // TASK-3054: the bot a new task goes to unless the creator picks another:
  // a coordinate-capability holder (idle first). Null when none or unreadable.
  routes.get("/api/tasks/fleet/coordinator", async (c) => {
    c.header("Cache-Control", "no-store");
    // `failed` tells "no coordinator" apart from "couldn't ask": the dialog
    // falls back to Nobody yet on failure rather than guessing a bot.
    try {
      const holders = await fetchHolders("coordinate");
      return c.json({ bot: pickHolder(holders), coordinators: holders.map((b) => b.slug), failed: false });
    } catch {
      return c.json({ bot: null, coordinators: [], failed: true });
    }
  });

  routes.get("/api/tasks/refs", async (c) => {
    const refs = c.req.queries("ref") ?? [];
    const found = await lookupTaskRefs(refs);
    return c.json({ tasks: Object.fromEntries(found) });
  });

  routes.get("/api/tasks/fleet", async (c) => {
    const [turns, running, doing] = await Promise.all([
      fetchTurnTasks(FLEET_HOURS),
      fetchRunningTurns(),
      prisma.agentTask.findMany({
        where: { status: "IN_PROGRESS" },
        select: { id: true, updatedAt: true, agentBotId: true },
      }),
    ]);
    const refs = await lookupTaskRefs(turns?.map((t) => t.task_ref) ?? []);
    c.header("Cache-Control", "no-store");
    return c.json(buildFleetView(turns, refs, doing, Date.now(), running));
  });
}
